#!/usr/bin/env python3
"""External multipart client. Output files contain IDs and ETags, never credentials."""
import argparse
import hashlib
import http.client
import json
import math
import os
import resource
import struct
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

LIMIT = 10_000_000_000
API = 'http://127.0.0.1:' + os.environ.get('SI312_API_PORT', '13000')


def emit(**event):
    print(json.dumps(event, sort_keys=True), flush=True)


def read_json(path):
    return json.loads(path.read_text())


def write_json(path, result):
    path.write_text(json.dumps(result, indent=2) + '\n')


def connect(url):
    parsed = urlsplit(url)
    return http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=180)


def target(url):
    parsed = urlsplit(url)
    return parsed.path + (('?' + parsed.query) if parsed.query else '')


def api(method, path, token, expected, body=None, idempotency=None):
    data = None if body is None else json.dumps(body).encode()
    headers = {'Authorization': f'Bearer {token}'}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    if idempotency:
        headers['Idempotency-Key'] = idempotency
    conn = connect(API)
    try:
        conn.request(method, path, data, headers)
        response = conn.getresponse()
        result = json.loads(response.read())
        if response.status != expected:
            raise RuntimeError(f'{method} {path}: HTTP {response.status}, expected {expected}, error={result.get("error")}')
        return result
    finally:
        conn.close()


def sha256(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def prepare(path):
    with path.open('r+b') as media:
        offset = media.seek(0, os.SEEK_END)
        media.write(struct.pack('>I4sQ', 1, b'free', LIMIT - offset))
        media.truncate(LIMIT)
    emit(sample='MP4 faststart with 64-bit free box', bytes=path.stat().st_size, sha256=sha256(path))


def setup(args, token, owner, state_path):
    size = LIMIT if args.mode == 'oversize' else args.file.stat().st_size
    denied = api('POST', '/videos', token, 413,
                 {'title': 'SI312 declared overflow', 'sizeBytes': LIMIT + 1}, str(uuid.uuid4()))
    emit(declaredBytes=LIMIT + 1, status=413, error=denied.get('error'))
    draft = api('POST', '/videos', token, 201,
                {'title': f'SI312 {args.mode}', 'sizeBytes': size}, str(uuid.uuid4()))
    draft['bytes'] = size
    draft['channel'] = owner['channel']
    write_json(state_path, draft)
    emit(draft=draft)


def put(conn, signed, data, before_remainder=None):
    conn.putrequest('PUT', target(signed), skip_accept_encoding=True)
    conn.putheader('Content-Length', str(len(data)))
    conn.endheaders()
    if before_remainder:
        conn.send(data[:512 * 1024])
        before_remainder()
        conn.send(data[512 * 1024:])
    else:
        conn.send(data)
    response = conn.getresponse()
    response.read()
    if response.status != 200 or not response.getheader('ETag'):
        raise RuntimeError(f'Multipart PUT: HTTP {response.status}')
    return response.getheader('ETag')


def transfer(args, token, state):
    code, upload_id = state['code'], state['uploadId']
    begin = f'/videos/{code}/uploads/{upload_id}'
    size, part_size = state['bytes'], state['partSizeBytes']
    count = math.ceil(size / part_size)
    stop = min(round(7_000_000_000 / part_size), count) if args.mode == 'first' else count
    if args.mode == 'resume':
        inventory = api('POST', begin + '/parts', token, 200, {'partNumbers': [count]})['received']
        retained = read_json(args.scratch / 'confirmed-parts.json')
        assert inventory == retained, 'Confirmed MinIO inventory changed after restarting the client'
        emit(resume_parts=len(inventory), retainedBytes=sum(p['sizeBytes'] for p in inventory))
    else:
        inventory = []
    start = len(inventory) + 1
    sent = 0
    first_put = time.time()
    source = args.file.open('rb') if args.mode != 'oversize' else None
    conn = None

    def query_during_upload():
        began = time.time()
        result = api('GET', f'/videos/{code}', token, 200)
        ended = time.time()
        assert result['state'] == 'draft'
        emit(putStarted=first_put, otherRequestStarted=began, otherRequestEnded=ended, state='draft')

    try:
        zeros = bytes(part_size + 1) if source is None else None
        for low in range(start, stop + 1, 100):
            part_numbers = list(range(low, min(low + 100, stop + 1)))
            response = api('POST', begin + '/parts', token, 200, {'partNumbers': part_numbers})
            assert [p['number'] for p in response['pending']] == part_numbers
            for part in response['pending']:
                number = part['number']
                offset = (number - 1) * part_size
                length = min(part_size, size - offset)
                if source is None:
                    length += (number == count)
                    data = zeros[:length]
                else:
                    source.seek(offset)
                    data = source.read(length)
                assert len(data) == length
                signed = part['putUrl']
                if conn is None:
                    conn = connect(signed)
                etag = put(conn, signed, data, query_during_upload if args.mode == 'first' and number == 1 else None)
                if args.mode == 'first' and number == 1:
                    emit(firstPutEnded=time.time())
                inventory.append({'number': number, 'sizeBytes': length, 'etag': etag})
                sent += length
            emit(throughPart=part_numbers[-1], bytesSent=sent)
    finally:
        if conn:
            conn.close()
        if source:
            source.close()
    actual = api('POST', begin + '/parts', token, 200, {'partNumbers': [count]})['received']
    assert actual == inventory
    suffix = 'confirmed' if args.mode == 'first' else args.mode
    write_json(args.scratch / f'{suffix}-parts.json', actual)
    if args.mode == 'first':
        emit(interrupted=True, confirmedBytes=sent, remainingBytes=size-sent,
             peakClientRssKiB=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        return
    emit(mode=args.mode, sentBytes=sent, totalBytes=sum(p['sizeBytes'] for p in actual),
         peakClientRssKiB=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)


def complete(args, token, state, oversized):
    code, upload_id = state['code'], state['uploadId']
    inventory = read_json(args.scratch / ('oversize-parts.json' if oversized else f'{args.inventory}-parts.json'))
    response = api('POST', f'/videos/{code}/uploads/{upload_id}/complete', token,
                   413 if oversized else 202,
                   {'parts': [{'number': p['number'], 'etag': p['etag']} for p in inventory]})
    emit(status=413 if oversized else 202, response=response, bytes=sum(p['sizeBytes'] for p in inventory))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['prepare', 'setup', 'setup-oversize', 'first', 'resume', 'oversize', 'small', 'complete', 'reject', 'download', 'permissions', 'status'])
    parser.add_argument('scratch', type=Path)
    parser.add_argument('file', type=Path)
    parser.add_argument('--inventory', default='resume')
    args = parser.parse_args()
    if args.mode == 'prepare':
        prepare(args.file)
        return
    owner = read_json(args.scratch / 'owner.json')
    token = owner['token']
    state_path = args.scratch / 'upload.json'
    if args.mode in ('setup', 'setup-oversize'):
        if args.mode == 'setup-oversize':
            args.mode = 'oversize'
        setup(args, token, owner, state_path)
        return
    state = read_json(state_path)
    code = state['code']
    if args.mode in ('first', 'resume', 'oversize', 'small'):
        transfer(args, token, state)
    elif args.mode in ('complete', 'reject'):
        complete(args, token, state, args.mode == 'reject')
    elif args.mode == 'status':
        emit(video=api('GET', f'/videos/{code}', token, 200))
    elif args.mode == 'download':
        link = api('POST', f'/videos/{code}/download-links', token, 200)
        conn = connect(link['url'])
        try:
            conn.request('GET', target(link['url']))
            response = conn.getresponse()
            if response.status != 200:
                raise RuntimeError(f'Download: HTTP {response.status}')
            hash_value = hashlib.sha256()
            size = 0
            while chunk := response.read(1024 * 1024):
                size += len(chunk)
                hash_value.update(chunk)
            observed = hash_value.hexdigest()
            assert size == args.file.stat().st_size and observed == sha256(args.file)
            emit(code=code, bytes=size, sha256=observed, attachment=response.getheader('Content-Disposition'))
        finally:
            conn.close()
    else:
        other = read_json(args.scratch / 'other.json')['token']
        for name in ['playback-links', 'download-links']:
            path = f'/videos/{code}/{name}'
            denied = api('POST', path, other, 404)
            link = api('POST', path, token, 200)
            from datetime import datetime
            expires = datetime.fromisoformat(link['expiresAt']).timestamp()
            time.sleep(max(0, expires-time.time()) + 1.05)
            conn = connect(link['url'])
            try:
                conn.request('GET', target(link['url']), headers={'Range': 'bytes=0-1023'})
                response = conn.getresponse()
                response.read()
                assert response.status == 403
            finally:
                conn.close()
            denied_again = api('POST', path, other, 404)
            renewed = api('POST', path, token, 200)
            assert denied['error'] == denied_again['error'] == 'VIDEO_NOT_FOUND'
            assert renewed['url'] != link['url']
            conn = connect(renewed['url'])
            try:
                conn.request('GET', target(renewed['url']), headers={'Range': 'bytes=0-1023'})
                response = conn.getresponse()
                assert response.status == 206 and len(response.read()) == 1024
            finally:
                conn.close()
            emit(code=code, route=name, otherFirst=404, expired=403, otherRenewal=404,
                 ownerRenewal=200, renewedGet=206)



if __name__ == '__main__':
    main()

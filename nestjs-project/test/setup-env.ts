const testDatabase = process.env.TEST_DB_NAME ?? 'streamtube_setup_test';

if (!testDatabase.endsWith('_test')) {
  throw new Error('TEST_DB_NAME must end with _test (disposable database)');
}

// AppModule reads DB_NAME; integration helpers currently read DB_DATABASE.
process.env.DB_NAME = testDatabase;
process.env.DB_DATABASE = testDatabase;

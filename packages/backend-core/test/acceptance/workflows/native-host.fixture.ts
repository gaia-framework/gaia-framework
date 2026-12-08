const { migrateGaiaDatabase, startCombinedWorkers, startGaiaBackend } = await import(
  process.env.GAIA_WORKFLOW_MATRIX_BACKEND_ENTRY ?? '../../../build/src/index.js'
);

switch (process.argv[2]) {
  case 'api':
    await startGaiaBackend();
    break;
  case 'worker':
    await startCombinedWorkers();
    break;
  case 'migrate':
    await migrateGaiaDatabase();
    if (process.connected) process.disconnect();
    break;
  default:
    throw new Error('Unknown local workflow fixture role');
}

import './src/config/env.js';
import { createConfigServiceFromFiles } from './src/config/config.js';
import { createKnexConfig } from './src/shared/persistence/knex/knexConfig.js';

const configService = createConfigServiceFromFiles();
export default createKnexConfig(configService);
import log from 'loglevel';

if (import.meta.env.PROD) {
  log.setLevel('warn');
} else {
  log.setLevel('debug');
}

const TAG = '[Frontend]';

const logger = {
  log: (...args: any[]) => log.log(TAG, ...args),
  debug: (...args: any[]) => log.debug(TAG, ...args),
  info: (...args: any[]) => log.info(TAG, ...args),
  warn: (...args: any[]) => log.warn(TAG, ...args),
  error: (...args: any[]) => log.error(TAG, ...args),
};

export default logger;
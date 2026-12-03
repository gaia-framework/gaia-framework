import log from 'loglevel';

if (process.env.NODE_ENV === 'production') {
  log.setLevel('warn');
} else {
  log.setLevel('debug');
}

const TAG = '[Admin Frontend]';

const logger = {
  log: (...args: any[]) => log.log(TAG, ...args),
  debug: (...args: any[]) => log.debug(TAG, ...args),
  info: (...args: any[]) => log.info(TAG, ...args),
  warn: (...args: any[]) => log.warn(TAG, ...args),
  error: (...args: any[]) => log.error(TAG, ...args),
};

export default logger;
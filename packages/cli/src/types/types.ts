export interface CliMessageOptions {
  [key: string]: any;
}

export interface CliMessage {
  message: string;
  options: CliMessageOptions;
  [key: string]: any;
}
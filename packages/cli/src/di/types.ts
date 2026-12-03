const TYPES = {
  ChatService: Symbol.for('ChatService'),
  ConversationService: Symbol.for('ConversationService'),
  GaiaFrameworkClient: Symbol.for('GaiaFrameworkClient'),
  ChatCommand: Symbol.for('ChatCommand'),
  ClientsCommand: Symbol.for('ClientsCommand'),
  UtilsCommand: Symbol.for('UtilsCommand'),
  AgentCommand: Symbol.for('AgentCommand'),
  ConfigCommand: Symbol.for('ConfigCommand'),
  SdkResourceCommand: Symbol.for('SdkResourceCommand'),
  AuthCommand: Symbol.for('AuthCommand'),
  CliClient: Symbol.for('CliClient'),
};

export default TYPES;

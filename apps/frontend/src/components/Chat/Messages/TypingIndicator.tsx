import React from 'react';
import './Message.css';

const TypingIndicator: React.FC = () => {
  return (
    <div className="message-container assistant typing-message-container">
      <div className="typing-indicator" role="status" aria-label="Typing">
        <span aria-hidden="true" />
        <span aria-hidden="true" />
        <span aria-hidden="true" />
      </div>
    </div>
  );
};

export default TypingIndicator;

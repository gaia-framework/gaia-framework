import React from 'react';
import { Turnstile } from '@marsidev/react-turnstile';

interface TurnstileChallengeProps {
  siteKey: string;
  action: string;
  resetKey?: number;
  onTokenChange: (token: string | null) => void;
}

const TurnstileChallenge: React.FC<TurnstileChallengeProps> = ({ siteKey, action, resetKey = 0, onTokenChange }) => {
  return (
    <Turnstile
      key={`${siteKey}:${action}:${resetKey}`}
      siteKey={siteKey}
      options={{
        action,
        appearance: 'always',
        size: 'flexible',
        responseField: false,
      }}
      onSuccess={(token) => onTokenChange(token)}
      onExpire={() => onTokenChange(null)}
      onError={() => onTokenChange(null)}
    />
  );
};

export default TurnstileChallenge;
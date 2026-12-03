export const isTokenExpired = (token: any) => {
  const now = Date.now() / 1000;
  return token.exp < now;
};

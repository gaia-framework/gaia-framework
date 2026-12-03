import { useContext } from "react";
import { AuthContext } from "../contexts/AuthContext";

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within a AuthProvider');
  }
  const isLoggedIn = context.loggedIn ?? !!context.accessToken;
  return { ...context, isLoggedIn };
};
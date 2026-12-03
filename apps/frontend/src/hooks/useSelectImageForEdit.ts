import { useLocation, useNavigate } from 'react-router-dom';

export function useSelectImageForEdit() {
  const location = useLocation();
  const navigate = useNavigate();
  return (mediaId: string) => {
    const inChat = location.pathname === '/' || /^\/conversations\/[^/]+$/.test(location.pathname);
    navigate(inChat ? location.pathname + location.search + location.hash : '/', { replace: inChat,
      state: { ...(inChat ? location.state : {}), imageEditMediaId: mediaId, imageEditRequestId: crypto.randomUUID() } });
  };
}

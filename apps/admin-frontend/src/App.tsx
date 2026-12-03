import './App.css';
import 'react-toastify/dist/ReactToastify.css';
import { AuthProvider } from './contexts/AuthProvider';
import { ToastContainer } from 'react-toastify';
import AppRouter from './AppRouter';

function App() {
  return (
    <AuthProvider>
      <ToastContainer position="top-center" />
      <AppRouter />
    </AuthProvider>
  );
}

export default App;
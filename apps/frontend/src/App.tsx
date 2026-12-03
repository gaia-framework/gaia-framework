import React from 'react';
import './App.css';
import 'react-toastify/dist/ReactToastify.css';
import AppRouter from './AppRouter';
import { ToastContainer } from 'react-toastify';
import { AuthProvider } from './contexts/AuthProvider';

const App: React.FC = () => {
  return (
    <AuthProvider>
      <ToastContainer position="top-center" />
      <AppRouter />
    </AuthProvider>
  );
};

export default App;

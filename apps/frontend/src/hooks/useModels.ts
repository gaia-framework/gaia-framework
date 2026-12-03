import { useContext } from 'react';
import { ModelsContext } from '../contexts/ModelsContext';

const useModels = () => {
  const context = useContext(ModelsContext);
  if (!context) {
    throw new Error('useModels must be used within a ModelProvider');
  }

  return context;
};

export default useModels;
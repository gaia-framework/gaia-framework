import React from 'react';
import './Sidebar.css';

interface SimpleSectionProps {
  title: string;
  icon: React.ReactNode;
  onClick: () => void;
  isActive?: boolean;
}

const SimpleSection: React.FC<SimpleSectionProps> = ({ title, icon, onClick, isActive = false }) => {
  return (
    <button
      type="button"
      className={`section-header section-link ${isActive ? 'active' : ''}`}
      onClick={onClick}
      aria-current={isActive ? 'page' : undefined}
    >
      {icon}
      <span>{title}</span>
    </button>
  );
};

export default SimpleSection;
import React from 'react';
import { Collapse } from 'react-bootstrap';
import AddIcon from '@mui/icons-material/Add';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import './Sidebar.css';

interface SectionProps {
  title: string;
  icon: React.ReactNode;
  addButtonLabel?: string;
  onAddButtonClick?: () => void;
  children: React.ReactNode;
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
}

const Section: React.FC<SectionProps> = ({ title, icon, addButtonLabel, onAddButtonClick, children, isOpen, setIsOpen }) => {
  const sectionId = React.useId();

  return (
    <section className="sidebar-section">
      <div className="sidebar-section-heading">
        <button
          type="button"
          className="section-header section-link"
          onClick={() => setIsOpen(!isOpen)}
          aria-expanded={isOpen}
          aria-controls={sectionId}
        >
          {icon}
          <span>{title}</span>
        </button>
        {onAddButtonClick && <button
          type="button"
          className="sidebar-icon-button"
          onClick={onAddButtonClick}
          aria-label={addButtonLabel}
          title={addButtonLabel}
        >
          <AddIcon fontSize="small" />
        </button>}
        <button
          type="button"
          className="sidebar-icon-button"
          onClick={() => setIsOpen(!isOpen)}
          aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${title.toLowerCase()}`}
          aria-expanded={isOpen}
          aria-controls={sectionId}
        >
          <ChevronRightIcon className={`section-chevron ${isOpen ? 'open' : ''}`} />
        </button>
      </div>
      <Collapse in={isOpen}>
        <div id={sectionId}>
          {children}
        </div>
      </Collapse>
    </section>
  );
};

export default Section;

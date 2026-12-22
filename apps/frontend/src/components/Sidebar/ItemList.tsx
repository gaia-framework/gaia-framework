import React, { useState } from 'react';
import { Dropdown } from 'react-bootstrap';
import QueryStatsIcon from '@mui/icons-material/QueryStats';
import TrashIcon from '../Icons/TrashIcon';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import EditIcon from '@mui/icons-material/Edit';
import TipsAndUpdatesOutlinedIcon from '@mui/icons-material/TipsAndUpdatesOutlined';
import FingerprintIcon from '@mui/icons-material/Fingerprint';
import DriveFileMoveOutlinedIcon from '@mui/icons-material/DriveFileMoveOutlined';
import './ItemList.css';

interface ItemListProps {
  items: any[];
  activeItemId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onInspect?: (id: string) => void;
  onMove?: (id: string) => void;
  onOpenInsights?: (id: string) => void;
  onOpenIdentity?: (id: string) => void;
  onEdit?: (id: string) => void; // Optional prop
  showEdit?: boolean;
  generateClassNames: (baseClass: string, activeClass: string, condition: boolean) => string;
  initialShowCount?: number; // New prop to determine how many items to show initially
  renderDetail?: (item: any) => React.ReactNode; // Optional function to render additional item details
}

const ItemList: React.FC<ItemListProps> = ({
  items,
  activeItemId,
  onSelect,
  onRemove,
  onEdit,
  onOpenInsights,
  onOpenIdentity,
  onInspect,
  onMove,
  showEdit = true,
  generateClassNames,
  initialShowCount = 5,
  renderDetail
}) => {
  const [visibleCount, setVisibleCount] = useState(initialShowCount);

  const handleLoadMore = () => {
    setVisibleCount(prevCount => Math.min(prevCount + 5, items.length));
  };

  const visibleItems = items.slice(0, visibleCount);
  const hasMoreItems = visibleCount < items.length;

  return (
    <ul className="conversations-group">
      {visibleItems.map(item => (
        <li
          className={generateClassNames('list-item', 'active', item.id === activeItemId)}
          key={item.id}
        >
          <div className="list-item-content">
            <button
              type="button"
              className="list-item-selection"
              aria-current={item.id === activeItemId ? 'page' : undefined}
              onClick={() => onSelect(item.id)}
            >
              <div className="list-item-main">
                <div className="list-item-title-row">
                  <span className="truncated-text" title={item.name || item.title}>{item.name || item.title}</span>
                  {item.hasUnread ? <span className="unread-indicator" aria-label="Unread conversation" /> : null}
                </div>
                {renderDetail && (
                  <div className="item-model">
                    {renderDetail(item)}
                  </div>
                )}
              </div>
            </button>
            <Dropdown align="end">
              <Dropdown.Toggle
                variant="link"
                bsPrefix="p-0 context-menu-button"
                aria-label={`More options for ${item.name || item.title}`}
              >
                <MoreVertIcon />
              </Dropdown.Toggle>
              <Dropdown.Menu className="sidebar-item-actions">
                {showEdit && onEdit && (
                  <Dropdown.Item onClick={() => onEdit(item.id)}>
                    <EditIcon /> Edit
                  </Dropdown.Item>
                )}
                {onInspect && (
                  <Dropdown.Item onClick={() => onInspect(item.id)}>
                    <QueryStatsIcon /> Inspect conversation
                  </Dropdown.Item>
                )}
                {onOpenInsights && (
                  <Dropdown.Item onClick={() => onOpenInsights(item.id)}>
                    <TipsAndUpdatesOutlinedIcon /> View insights
                  </Dropdown.Item>
                )}
                {onOpenIdentity && (
                  <Dropdown.Item onClick={() => onOpenIdentity(item.id)}>
                    <FingerprintIcon /> View identity
                  </Dropdown.Item>
                )}
                {onMove && (
                  <Dropdown.Item onClick={() => onMove(item.id)}>
                    <DriveFileMoveOutlinedIcon /> Move to project
                  </Dropdown.Item>
                )}
                <Dropdown.Item className="sidebar-item-delete" onClick={() => onRemove(item.id)}>
                  <TrashIcon aria-hidden="true" /> Delete
                </Dropdown.Item>
              </Dropdown.Menu>
            </Dropdown>
          </div>
        </li>
      ))}
      {hasMoreItems && (
        <li className="show-more-row">
          <button type="button" className="show-more" onClick={handleLoadMore}>
            <ExpandMoreIcon className={`expand-icon ${hasMoreItems ? 'expanded' : ''}`} />
            <span>Load more</span>
          </button>
        </li>
      )}
    </ul>
  );
};

export default ItemList;

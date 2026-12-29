import { useInRouterContext } from 'react-router-dom';
import { useSelectImageForEdit } from '../../../hooks/useSelectImageForEdit';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import './UseImageForEditButton.css';

/** Selection only. The selected conversation model still owns routing and execution. */
export default function UseImageForEditButton({ mediaId }: { mediaId?: string }) {
  const hasRouter = useInRouterContext();
  return mediaId && hasRouter ? <SelectionButton mediaId={mediaId} /> : null;
}

function SelectionButton({ mediaId }: Readonly<{ mediaId: string }>) {
  const select = useSelectImageForEdit();
  return <button type="button" className="use-image-for-edit" onClick={() => select(mediaId)}
    title="Attach this image, then describe your changes. This does not switch models or enable tools.">
    <EditOutlinedIcon aria-hidden="true" fontSize="inherit" />Use for edit
  </button>;
}

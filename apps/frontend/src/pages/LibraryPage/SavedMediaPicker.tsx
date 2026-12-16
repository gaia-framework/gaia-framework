import { useId, useRef, type ReactNode } from 'react';
import Autocomplete, { createFilterOptions } from '@mui/material/Autocomplete';
import type { MediaDto } from '@gaia-framework/browser-sdk';
import { formatBytes, mediaTitle } from './mediaPresentation';
import ImageOutlined from '@mui/icons-material/ImageOutlined';
import VideocamOutlined from '@mui/icons-material/VideocamOutlined';
import AudioFileOutlined from '@mui/icons-material/AudioFileOutlined';

const filterMedia = createFilterOptions<MediaDto>({
  stringify: item => [mediaTitle(item), item.prompt, item.fileName, item.generationModel, item.mimeType].join(' '),
});

export function MediaThumbnail({ media }: Readonly<{ media: MediaDto }>) {
  return (
    <span className="video-reference-thumbnail" aria-hidden="true">
      {media.type === 'image' && media.signedUrl && <img loading="lazy" src={media.signedUrl} alt="" />}
      {media.type === 'image' && !media.signedUrl && <ImageOutlined fontSize="small" />}
      {media.type === 'video' && <VideocamOutlined fontSize="small" />}
      {media.type === 'audio' && <AudioFileOutlined fontSize="small" />}
    </span>
  );
}

type PickerProps = {
  label: string;
  placeholder?: string;
  action?: ReactNode;
  descriptionId?: string;
  options: MediaDto[];
  loading: boolean;
  selected?: MediaDto;
  disabled?: boolean;
  unavailable?: (item: MediaDto) => boolean;
  onSelect: (item: MediaDto | null) => void;
};

export default function SavedMediaPicker({
  label, placeholder = 'Search saved media', action, descriptionId, options, loading, selected, disabled, unavailable, onSelect,
}: Readonly<PickerProps>) {
  const id = useId();
  const field = useRef<HTMLDivElement>(null);

  return (
    <div ref={field} className={action ? 'library-picker-with-action' : undefined}>
      <label className="form-label" id={`${id}-label`} htmlFor={id}>{label}</label>
      <Autocomplete
        id={id}
        openOnFocus
        options={options}
        value={selected ?? null}
        disabled={disabled}
        loading={loading}
        loadingText="Loading media…"
        noOptionsText={options.length ? 'No matches in loaded media' : 'No compatible media available'}
        filterOptions={filterMedia}
        getOptionKey={item => item.id}
        getOptionLabel={item => mediaTitle(item)}
        getOptionDisabled={unavailable}
        isOptionEqualToValue={(left, right) => left.id === right.id}
        onChange={(_, item) => onSelect(item)}
        blurOnSelect
        slotProps={{
          popper: {
            className: 'library-picker-menu',
            container: () => field.current?.closest<HTMLElement>('.modal') ?? document.body,
          },
        }}
        renderInput={({ slotProps }) => (
          <div ref={slotProps.input.ref} className="library-picker-input">
            <input {...slotProps.htmlInput} className="form-control" placeholder={placeholder}
              aria-describedby={descriptionId} />
            {slotProps.input.endAdornment}
          </div>
        )}
        renderOption={({ key, ...attributes }, item) => (
          <li key={key} {...attributes}>
            <MediaThumbnail media={item} />
            <div className="library-picker-description">
              <span>{mediaTitle(item)}</span>
              <small>
                {[item.generationModel || item.mimeType?.split('/').pop()?.toUpperCase(),
                  item.type === 'audio' && item.duration && Math.round(item.duration) + ' s',
                  item.fileSize && formatBytes(item.fileSize),
                  item.createdAt && new Date(item.createdAt).toLocaleString(undefined, {
                    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
                  })].filter(Boolean).join(' · ')}
              </small>
            </div>
          </li>
        )}
      />
      {action}
    </div>
  );
}

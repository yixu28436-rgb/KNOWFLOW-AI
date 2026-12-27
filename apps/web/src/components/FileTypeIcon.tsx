import {
  IconFile,
  IconFileSpreadsheet,
  IconFileText,
  IconFileTypeCsv,
  IconFileTypePdf,
  IconMarkdown,
  IconPhoto,
  IconPresentation,
} from '@tabler/icons-react';
import type { ComponentType } from 'react';
import { extensionMeta } from '../lib/labels';

const ICONS: Record<string, ComponentType<{ size?: number | string; stroke?: number | string }>> = {
  pdf: IconFileTypePdf,
  docx: IconFileText,
  xlsx: IconFileSpreadsheet,
  pptx: IconPresentation,
  txt: IconFileText,
  md: IconMarkdown,
  csv: IconFileTypeCsv,
  png: IconPhoto,
  jpg: IconPhoto,
  jpeg: IconPhoto,
};

const SIZES = {
  sm: { box: 28, icon: 16, radius: 8 },
  md: { box: 38, icon: 20, radius: 11 },
  lg: { box: 48, icon: 25, radius: 13 },
} as const;

export interface FileTypeIconProps {
  extension: string;
  size?: keyof typeof SIZES;
  className?: string;
}

/** Coloured document-type tile used across library, search and citations. */
export function FileTypeIcon({ extension, size = 'md', className }: FileTypeIconProps) {
  const meta = extensionMeta(extension);
  const dims = SIZES[size];
  const Icon = ICONS[extension.toLowerCase()] ?? IconFile;
  return (
    <span
      className={`kf-file-icon ${className ?? ''}`}
      style={{
        width: dims.box,
        height: dims.box,
        borderRadius: dims.radius,
        background: `${meta.color}1c`,
        color: meta.color,
      }}
      aria-hidden="true"
    >
      <Icon size={dims.icon} stroke={1.7} />
    </span>
  );
}

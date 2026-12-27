import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Alert,
  Button,
  Group,
  Modal,
  Progress,
  Select,
  Stack,
  Text,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconCheck,
  IconCircleCheck,
  IconCloudUpload,
  IconCopy,
  IconFileAlert,
  IconX,
} from '@tabler/icons-react';
import { documentsApi } from '../../api/endpoints';
import type { Folder, UploadResponse } from '../../api/types';
import { getErrorMessage } from '../../api/client';
import { formatBytes } from '../../lib/format';
import { ALLOWED_EXTENSIONS, extensionMeta } from '../../lib/labels';
import { buildTree, compareByName, flattenTree } from '../../lib/tree';
import { FileTypeIcon } from '../FileTypeIcon';

interface RejectedFile {
  filename: string;
  message: string;
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1).toLowerCase() : '';
}

function partitionFiles(
  incoming: File[],
  existing: File[],
  limits: { maxMb: number; maxCount: number },
): { accepted: File[]; rejected: RejectedFile[] } {
  const accepted: File[] = [];
  const rejected: RejectedFile[] = [];
  const seen = new Set(existing.map((file) => `${file.name}:${file.size}`));
  let count = existing.length;
  const maxBytes = limits.maxMb * 1024 * 1024;
  for (const file of incoming) {
    const ext = extensionOf(file.name);
    if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) {
      rejected.push({ filename: file.name, message: '不支持的文件类型' });
      continue;
    }
    if (file.size === 0) {
      rejected.push({ filename: file.name, message: '文件为空（0 字节）' });
      continue;
    }
    if (file.size > maxBytes) {
      rejected.push({ filename: file.name, message: `超过单文件上限 ${limits.maxMb} MB` });
      continue;
    }
    if (count >= limits.maxCount) {
      rejected.push({ filename: file.name, message: `本批次最多上传 ${limits.maxCount} 个文件` });
      continue;
    }
    const key = `${file.name}:${file.size}`;
    if (seen.has(key)) {
      rejected.push({ filename: file.name, message: '已在待上传列表中' });
      continue;
    }
    seen.add(key);
    accepted.push(file);
    count += 1;
  }
  return { accepted, rejected };
}

export interface UploadModalProps {
  opened: boolean;
  onClose: () => void;
  folders: Folder[];
  defaultFolderId: string | null;
  maxUploadMb: number;
  maxBatchFiles: number;
  /** Files dropped onto the library page before opening the dialog. */
  initialFiles?: File[];
  onUploaded?: (result: UploadResponse) => void;
}

/**
 * Multi-file upload dialog: click-to-pick or drag-and-drop, client-side
 * pre-validation, XHR progress, and a result view that distinguishes
 * uploaded / duplicate / failed files. Uses the real multipart API.
 */
export function UploadModal({
  opened,
  onClose,
  folders,
  defaultFolderId,
  maxUploadMb,
  maxBatchFiles,
  initialFiles,
  onUploaded,
}: UploadModalProps) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  const [files, setFiles] = useState<File[]>([]);
  const [rejected, setRejected] = useState<RejectedFile[]>([]);
  const [folderChoice, setFolderChoice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResponse | null>(null);

  // Capture the latest props for the open-transition reset without re-running
  // the reset when queries refetch while the dialog is open.
  const latest = useRef({ folders, defaultFolderId, maxUploadMb, maxBatchFiles, initialFiles });
  latest.current = { folders, defaultFolderId, maxUploadMb, maxBatchFiles, initialFiles };

  useEffect(() => {
    if (!opened) return;
    const snap = latest.current;
    setFiles([]);
    setRejected([]);
    setError(null);
    setProgress(0);
    setUploading(false);
    setResult(null);
    setDragging(false);
    dragDepth.current = 0;
    const folderExists = Boolean(snap.defaultFolderId && snap.folders.some((folder) => folder.id === snap.defaultFolderId));
    setFolderChoice(folderExists ? snap.defaultFolderId : null);
    if (snap.initialFiles && snap.initialFiles.length > 0) {
      const partitioned = partitionFiles(snap.initialFiles, [], {
        maxMb: snap.maxUploadMb,
        maxCount: snap.maxBatchFiles,
      });
      setFiles(partitioned.accepted);
      setRejected(partitioned.rejected);
    }
  }, [opened]);

  const folderOptions = useMemo(() => {
    const tree = buildTree(folders, { compare: compareByName });
    return flattenTree(tree).map(({ node, depth }) => ({
      value: node.id,
      label: `${'　'.repeat(depth)}${node.name}`,
    }));
  }, [folders]);

  const addFiles = (incoming: File[]): void => {
    if (uploading || result || incoming.length === 0) return;
    setError(null);
    const partitioned = partitionFiles(incoming, files, { maxMb: maxUploadMb, maxCount: maxBatchFiles });
    if (partitioned.accepted.length > 0) setFiles((prev) => [...prev, ...partitioned.accepted]);
    if (partitioned.rejected.length > 0) setRejected((prev) => [...prev, ...partitioned.rejected]);
  };

  const removeFile = (index: number): void => {
    if (uploading) return;
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleClose = (): void => {
    if (uploading) return;
    onClose();
  };

  const startUpload = async (): Promise<void> => {
    if (uploading || files.length === 0) return;
    setUploading(true);
    setError(null);
    setProgress(0);
    try {
      const response = await documentsApi.upload(files, {
        folderId: folderChoice,
        source: 'upload',
        onProgress: (percent) => setProgress(percent),
      });
      setResult(response);
      setFiles([]);
      setUploading(false);
      onUploaded?.(response);
    } catch (caught) {
      setError(getErrorMessage(caught, '上传失败，请稍后重试。'));
      setUploading(false);
      setProgress(0);
    }
  };

  const resetForMore = (): void => {
    setResult(null);
    setFiles([]);
    setRejected([]);
    setError(null);
    setProgress(0);
  };

  const goToDocument = (id: string): void => {
    onClose();
    navigate(`/documents/${id}`);
  };

  const uploadCount = result?.uploaded.length ?? 0;
  const duplicateCount = result?.duplicates.length ?? 0;
  const failedCount = result?.failed.length ?? 0;

  return (
    <Modal
      opened={opened}
      onClose={handleClose}
      title={
        <span style={{ fontWeight: 700 }}>{result ? '上传结果' : '上传资料'}</span>
      }
      size="lg"
      closeOnClickOutside={!uploading}
      closeOnEscape={!uploading}
      withCloseButton={!uploading}
      data-testid="upload-modal"
    >
      {result ? (
        <Stack gap="md">
          <div className="kf-upload-summary" role="status" aria-live="polite">
            <div className="kf-upload-summary-item" data-tone="ok">
              <IconCircleCheck size={18} aria-hidden="true" />
              <span>已上传</span>
              <strong>{uploadCount}</strong>
            </div>
            <div className="kf-upload-summary-item" data-tone={duplicateCount > 0 ? 'warn' : undefined}>
              <IconCopy size={18} aria-hidden="true" />
              <span>重复跳过</span>
              <strong>{duplicateCount}</strong>
            </div>
            <div className="kf-upload-summary-item" data-tone={failedCount > 0 ? 'danger' : undefined}>
              <IconFileAlert size={18} aria-hidden="true" />
              <span>失败</span>
              <strong>{failedCount}</strong>
            </div>
          </div>

          {uploadCount > 0 ? (
            <div>
              <div className="kf-upload-result-title">
                <IconCheck size={15} aria-hidden="true" /> 已加入解析队列
              </div>
              <ul className="kf-upload-result-list">
                {result.uploaded.map((doc) => (
                  <li key={doc.id} className="kf-upload-result-row">
                    <FileTypeIcon extension={doc.extension} size="sm" />
                    <span className="kf-grow">
                      <span className="kf-upload-result-name kf-truncate">{doc.title}</span>
                      <span className="kf-tiny kf-muted">
                        {extensionMeta(doc.extension).label} · {formatBytes(doc.sizeBytes)} · 正在后台解析与索引
                      </span>
                    </span>
                    <Button size="xs" variant="light" onClick={() => goToDocument(doc.id)}>
                      查看资料
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {duplicateCount > 0 ? (
            <div>
              <div className="kf-upload-result-title kf-upload-result-title--warn">
                <IconCopy size={15} aria-hidden="true" /> 内容重复，未重复保存
              </div>
              <ul className="kf-upload-result-list">
                {result.duplicates.map((duplicate) => (
                  <li key={`${duplicate.sha256}-${duplicate.filename}`} className="kf-upload-result-row">
                    <span className="kf-grow">
                      <span className="kf-upload-result-name kf-truncate">{duplicate.filename}</span>
                      <span className="kf-tiny kf-muted">
                        已存在同名内容：{duplicate.existingTitle}
                      </span>
                    </span>
                    <Button size="xs" variant="light" color="gray" onClick={() => goToDocument(duplicate.existingId)}>
                      打开已有资料
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {failedCount > 0 ? (
            <div>
              <div className="kf-upload-result-title kf-upload-result-title--danger">
                <IconAlertTriangle size={15} aria-hidden="true" /> 上传失败
              </div>
              <ul className="kf-upload-result-list">
                {result.failed.map((failure, index) => (
                  <li key={`${failure.filename}-${index}`} className="kf-upload-result-row">
                    <span className="kf-grow">
                      <span className="kf-upload-result-name kf-truncate">{failure.filename}</span>
                      <span className="kf-tiny kf-text-danger kf-wrap-anywhere">{failure.message}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {uploadCount === 0 && duplicateCount === 0 && failedCount === 0 ? (
            <Text size="sm" c="dimmed">
              服务器没有返回上传结果，请检查文件后重试。
            </Text>
          ) : null}

          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={resetForMore}>
              继续上传
            </Button>
            <Button onClick={onClose} data-testid="upload-done">
              完成
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="md">
          <div>
            <Text size="sm" c="dimmed" style={{ lineHeight: 1.65 }}>
              支持 PDF、Word（DOCX）、Excel（XLSX）、PPT（PPTX）、TXT、Markdown、CSV、PNG 与 JPG。
              单文件不超过 {maxUploadMb} MB，单批最多 {maxBatchFiles} 个文件。上传后会进入解析、切分与索引队列；
              AI 摘要与知识提取需要先在设置中配置模型。
            </Text>
          </div>

          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".pdf,.docx,.xlsx,.pptx,.txt,.md,.markdown,.csv,.png,.jpg,.jpeg"
            className="kf-sr-only"
            aria-label="选择要上传的文件"
            data-testid="upload-input"
            tabIndex={-1}
            onChange={(event) => {
              const selected = Array.from(event.currentTarget.files ?? []);
              addFiles(selected);
              event.currentTarget.value = '';
            }}
          />
          <button
            type="button"
            className={`kf-upload-dropzone ${dragging ? 'is-dragging' : ''}`}
            data-testid="upload-dropzone"
            onClick={() => inputRef.current?.click()}
            onDragEnter={(event) => {
              event.preventDefault();
              dragDepth.current += 1;
              setDragging(true);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
            }}
            onDragLeave={(event) => {
              event.preventDefault();
              dragDepth.current = Math.max(0, dragDepth.current - 1);
              if (dragDepth.current === 0) setDragging(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              dragDepth.current = 0;
              setDragging(false);
              addFiles(Array.from(event.dataTransfer.files ?? []));
            }}
            disabled={uploading}
          >
            <span className="kf-upload-dropzone-icon" aria-hidden="true">
              <IconCloudUpload size={28} stroke={1.6} />
            </span>
            <span className="kf-upload-dropzone-title">拖拽文件到这里，或点击选择文件</span>
            <span className="kf-upload-dropzone-hint">可一次选择多个文件；表格、文档与图片均可</span>
          </button>

          {rejected.length > 0 ? (
            <Alert
              color="orange"
              variant="light"
              icon={<IconAlertTriangle size={17} />}
              title={`${rejected.length} 个文件未加入上传`}
              role="status"
            >
              <ul className="kf-upload-rejected">
                {rejected.map((item, index) => (
                  <li key={`${item.filename}-${index}`}>
                    <strong>{item.filename}</strong>：{item.message}
                  </li>
                ))}
              </ul>
            </Alert>
          ) : null}

          {files.length > 0 ? (
            <div>
              <div className="kf-between" style={{ marginBottom: 8 }}>
                <Text size="sm" fw={650}>
                  待上传文件（{files.length}）
                </Text>
                <button
                  type="button"
                  className="kf-inline-link kf-small"
                  onClick={() => !uploading && setFiles([])}
                  disabled={uploading}
                >
                  清空列表
                </button>
              </div>
              <ul className="kf-upload-list" aria-label="待上传文件">
                {files.map((file, index) => (
                  <li key={`${file.name}-${file.size}-${index}`} className="kf-upload-file">
                    <FileTypeIcon extension={extensionOf(file.name) || 'txt'} size="sm" />
                    <span className="kf-grow">
                      <span className="kf-upload-file-name kf-truncate">{file.name}</span>
                      <span className="kf-tiny kf-muted">{formatBytes(file.size)}</span>
                    </span>
                    <button
                      type="button"
                      className="kf-icon-plain"
                      onClick={() => removeFile(index)}
                      disabled={uploading}
                      aria-label={`移除 ${file.name}`}
                      title="移除"
                    >
                      <IconX size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <Select
            label="上传到文件夹"
            placeholder="不放入文件夹"
            data={folderOptions}
            value={folderChoice}
            onChange={setFolderChoice}
            clearable
            searchable
            nothingFoundMessage="没有匹配的文件夹"
            leftSection={<IconCloudUpload size={16} />}
            disabled={uploading}
            description="留空则放入「全部资料」根目录，之后也可以移动。"
          />

          {uploading || progress > 0 ? (
            <div aria-live="polite">
              <div className="kf-between" style={{ marginBottom: 6 }}>
                <Text size="xs" fw={600}>
                  {uploading ? '正在上传…' : '上传完成'}
                </Text>
                <Text size="xs" c="dimmed" className="kf-tnum">
                  {progress}%
                </Text>
              </div>
              <Progress value={progress} color="jade" size="md" radius="xl" aria-label="上传进度" />
            </div>
          ) : null}

          {error ? (
            <Alert color="red" variant="light" icon={<IconAlertTriangle size={17} />} title="上传失败" role="alert">
              {error}
            </Alert>
          ) : null}

          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={handleClose} disabled={uploading}>
              取消
            </Button>
            <Button
              onClick={() => void startUpload()}
              loading={uploading}
              disabled={files.length === 0}
              leftSection={<IconCloudUpload size={16} />}
              data-testid="upload-submit"
            >
              {uploading ? `上传中 ${progress}%` : `开始上传${files.length ? `（${files.length}）` : ''}`}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

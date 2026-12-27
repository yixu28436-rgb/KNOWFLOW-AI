import { useEffect, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { Alert, Button, Group, Modal, Stack, TextInput, Textarea } from '@mantine/core';
import { getErrorMessage } from '../api/client';

export interface TextPromptModalProps {
  opened: boolean;
  onClose: () => void;
  /** Runs on submit; the modal closes automatically on success and shows thrown errors. */
  onSubmit: (value: string) => Promise<void> | void;
  title: string;
  label: string;
  description?: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  required?: boolean;
  requiredMessage?: string;
  maxLength?: number;
  minLength?: number;
  /** Use a textarea instead of a single-line input. */
  multiline?: boolean;
  minRows?: number;
  testId?: string;
}

/** Small single-field prompt modal used for folder names, tag names, titles, etc. */
export function TextPromptModal({
  opened,
  onClose,
  onSubmit,
  title,
  label,
  description,
  initialValue = '',
  placeholder,
  confirmLabel = '保存',
  cancelLabel = '取消',
  required = true,
  requiredMessage = '此项不能为空',
  maxLength,
  minLength,
  multiline = false,
  minRows = 3,
  testId = 'text-prompt',
}: TextPromptModalProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (opened) {
      setValue(initialValue);
      setError(null);
      setFieldError(null);
      setBusy(false);
    }
  }, [opened, initialValue]);

  const validate = (candidate: string): string | null => {
    const trimmed = candidate.trim();
    if (required && trimmed.length === 0) return requiredMessage;
    if (minLength !== undefined && trimmed.length < minLength) return `至少需要 ${minLength} 个字符`;
    if (maxLength !== undefined && trimmed.length > maxLength) return `最多 ${maxLength} 个字符`;
    return null;
  };

  const handleSubmit = async (): Promise<void> => {
    const validation = validate(value);
    if (validation) {
      setFieldError(validation);
      return;
    }
    setBusy(true);
    setError(null);
    setFieldError(null);
    try {
      await onSubmit(value.trim());
      onClose();
    } catch (caught) {
      setError(getErrorMessage(caught, '保存失败，请稍后重试。'));
    } finally {
      setBusy(false);
    }
  };

  const commonProps = {
    label,
    description,
    placeholder,
    value,
    autoFocus: true,
    disabled: busy,
    required,
    error: fieldError ?? undefined,
    'data-testid': `${testId}-input`,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setValue(event.currentTarget.value);
      if (fieldError) setFieldError(null);
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (!multiline && event.key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        void handleSubmit();
      }
    },
  };

  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={<span style={{ fontWeight: 700 }}>{title}</span>}
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
      withCloseButton={!busy}
      size="md"
    >
      <Stack gap="md">
        {multiline ? (
          <Textarea {...commonProps} autosize minRows={minRows} maxLength={maxLength} />
        ) : (
          <TextInput {...commonProps} maxLength={maxLength} autoComplete="off" />
        )}
        {error ? (
          <Alert color="red" variant="light" role="alert">
            {error}
          </Alert>
        ) : null}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button onClick={() => void handleSubmit()} loading={busy} data-testid={`${testId}-submit`}>
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

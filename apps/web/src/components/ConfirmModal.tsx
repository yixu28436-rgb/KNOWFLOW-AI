import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import { IconAlertTriangle, IconCheck } from '@tabler/icons-react';
import { getErrorMessage } from '../api/client';

export interface ConfirmModalProps {
  opened: boolean;
  onClose: () => void;
  /**
   * Perform the action. The modal shows a spinner while it runs, displays any
   * thrown error, and closes itself on success.
   */
  onConfirm: () => Promise<void> | void;
  title: string;
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Mantine color for the confirm button (default red). */
  color?: string;
  /** When set, the user must type this exact text to enable confirmation. */
  requireText?: string;
  requireLabel?: string;
  requirePlaceholder?: string;
  /** Extra warning shown above the input. */
  warning?: ReactNode;
  icon?: ReactNode;
  size?: string;
}

/**
 * Confirmation dialog for destructive / irreversible actions.
 * A second-factor "type to confirm" input is used for permanent deletion and
 * backup restore (RESTORE).
 */
export function ConfirmModal({
  opened,
  onClose,
  onConfirm,
  title,
  children,
  confirmLabel = '确认',
  cancelLabel = '取消',
  color = 'red',
  requireText,
  requireLabel,
  requirePlaceholder,
  warning,
  icon,
  size = 'md',
}: ConfirmModalProps) {
  const [typed, setTyped] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (opened) {
      setTyped('');
      setError(null);
      setSubmitting(false);
    }
  }, [opened]);

  const textSatisfied = !requireText || typed.trim() === requireText.trim();

  const handleConfirm = async (): Promise<void> => {
    if (!textSatisfied || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (caught) {
      setError(getErrorMessage(caught, '操作失败，请稍后重试。'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title={
        <span className="kf-row" style={{ gap: 8 }}>
          {icon ?? <IconAlertTriangle size={20} color={`var(--mantine-color-${color}-6)`} aria-hidden="true" />}
          <span style={{ fontWeight: 700 }}>{title}</span>
        </span>
      }
      closeOnClickOutside={!submitting}
      closeOnEscape={!submitting}
      withCloseButton={!submitting}
      size={size}
      data-testid="confirm-modal"
    >
      <Stack gap="md">
        {children ? (
          <div style={{ fontSize: '0.9rem', lineHeight: 1.7, color: 'var(--kf-ink-2)' }}>{children}</div>
        ) : null}
        {warning ? (
          <Alert color="orange" variant="light" icon={<IconAlertTriangle size={17} />} role="note">
            {warning}
          </Alert>
        ) : null}
        {requireText ? (
          <TextInput
            label={requireLabel ?? `请输入 ${requireText} 以确认`}
            placeholder={requirePlaceholder ?? requireText}
            value={typed}
            onChange={(event) => setTyped(event.currentTarget.value)}
            data-testid="confirm-input"
            data-autofocus
            autoComplete="off"
            disabled={submitting}
            error={typed && !textSatisfied ? '输入内容不匹配' : undefined}
          />
        ) : null}
        {error ? (
          <Alert color="red" variant="light" role="alert" icon={<IconAlertTriangle size={17} />}>
            {error}
          </Alert>
        ) : null}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose} disabled={submitting}>
            {cancelLabel}
          </Button>
          <Button
            color={color}
            onClick={() => void handleConfirm()}
            loading={submitting}
            disabled={!textSatisfied}
            leftSection={!submitting ? <IconCheck size={16} /> : undefined}
            data-testid="confirm-submit"
          >
            {confirmLabel}
          </Button>
        </Group>
        {requireText ? (
          <Text size="xs" c="dimmed">
            此操作不可撤销，请仔细核对。
          </Text>
        ) : null}
      </Stack>
    </Modal>
  );
}

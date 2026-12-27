import { createElement } from 'react';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconCheck, IconInfoCircle } from '@tabler/icons-react';
import { getErrorMessage } from '../api/client';

/** Thin wrappers around Mantine notifications with consistent Chinese copy + icons. */
export function notifySuccess(message: string, title = '操作成功'): void {
  notifications.show({
    title,
    message,
    color: 'jade',
    icon: createElement(IconCheck, { size: 18 }),
    autoClose: 3200,
  });
}

export function notifyError(error: unknown, title = '操作失败', fallback = '请稍后重试'): void {
  notifications.show({
    title,
    message: getErrorMessage(error, fallback),
    color: 'red',
    icon: createElement(IconAlertTriangle, { size: 18 }),
    autoClose: 6500,
  });
}

export function notifyInfo(message: string, title = '提示'): void {
  notifications.show({
    title,
    message,
    color: 'blue',
    icon: createElement(IconInfoCircle, { size: 18 }),
    autoClose: 4500,
  });
}

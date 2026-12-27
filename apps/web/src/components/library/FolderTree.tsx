import { useEffect, useMemo, useState } from 'react';
import { ActionIcon, Menu, Tooltip } from '@mantine/core';
import {
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconFolder,
  IconFolderPlus,
  IconFolders,
  IconPencil,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react';
import type { Folder } from '../../api/types';
import { buildTree, compareByName, type TreeNode } from '../../lib/tree';

export interface FolderTreeProps {
  folders: Folder[];
  activeFolderId: string | null;
  activeTrash: boolean;
  totalCount?: number;
  trashCount?: number;
  onSelectFolder: (id: string | null) => void;
  onSelectTrash: () => void;
  onCreateRoot: () => void;
  onCreateChild: (parentId: string) => void;
  onRename: (folder: Folder) => void;
  onMove: (folder: Folder) => void;
  onDelete: (folder: Folder) => void;
  /** Hide the built-in heading when hosted in a Drawer with its own title. */
  hideHeader?: boolean;
}

interface FolderNodeProps {
  node: TreeNode<Folder>;
  activeFolderId: string | null;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  onSelectFolder: (id: string) => void;
  onCreateChild: (parentId: string) => void;
  onRename: (folder: Folder) => void;
  onMove: (folder: Folder) => void;
  onDelete: (folder: Folder) => void;
}

function FolderNode({
  node,
  activeFolderId,
  collapsed,
  onToggle,
  onSelectFolder,
  onCreateChild,
  onRename,
  onMove,
  onDelete,
}: FolderNodeProps) {
  const folder = node.node;
  const hasChildren = node.children.length > 0;
  const isCollapsed = collapsed.has(folder.id);
  const active = activeFolderId === folder.id;

  return (
    <li role="none">
      <div className="kf-tree-row" style={{ paddingLeft: node.depth * 14 }}>
        {hasChildren ? (
          <button
            type="button"
            className="kf-tree-chevron"
            onClick={() => onToggle(folder.id)}
            aria-label={isCollapsed ? `展开文件夹「${folder.name}」` : `收起文件夹「${folder.name}」`}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? <IconChevronRight size={14} /> : <IconChevronDown size={14} />}
          </button>
        ) : (
          <span className="kf-tree-chevron kf-tree-chevron--leaf" aria-hidden="true" />
        )}
        <button
          type="button"
          className="kf-tree-select"
          aria-current={active ? 'page' : undefined}
          onClick={() => onSelectFolder(folder.id)}
          title={folder.name}
        >
          <IconFolder size={16} stroke={1.7} className="kf-tree-folder-icon" aria-hidden="true" />
          <span className="kf-tree-name kf-truncate">{folder.name}</span>
          <span className="kf-tree-count kf-tnum" aria-label={`${folder.documentCount} 份资料`}>
            {folder.documentCount}
          </span>
        </button>
        <Menu position="bottom-end" width={176} shadow="md" withinPortal>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              className="kf-tree-action"
              aria-label={`文件夹「${folder.name}」操作`}
            >
              <IconDots size={16} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<IconFolderPlus size={15} />} onClick={() => onCreateChild(folder.id)}>
              新建子文件夹
            </Menu.Item>
            <Menu.Item leftSection={<IconPencil size={15} />} onClick={() => onRename(folder)}>
              重命名
            </Menu.Item>
            <Menu.Item leftSection={<IconFolders size={15} />} onClick={() => onMove(folder)}>
              移动到…
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" leftSection={<IconTrash size={15} />} onClick={() => onDelete(folder)}>
              删除文件夹
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </div>
      {hasChildren && !isCollapsed ? (
        <ul role="group" className="kf-tree-children">
          {node.children.map((child) => (
            <FolderNode
              key={child.node.id}
              node={child}
              activeFolderId={activeFolderId}
              collapsed={collapsed}
              onToggle={onToggle}
              onSelectFolder={onSelectFolder}
              onCreateChild={onCreateChild}
              onRename={onRename}
              onMove={onMove}
              onDelete={onDelete}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Sidebar folder tree with multi-level CRUD; shared by the inline aside and mobile drawer. */
export function FolderTree({
  folders,
  activeFolderId,
  activeTrash,
  totalCount,
  trashCount,
  onSelectFolder,
  onSelectTrash,
  onCreateRoot,
  onCreateChild,
  onRename,
  onMove,
  onDelete,
  hideHeader = false,
}: FolderTreeProps) {
  const tree = useMemo(() => buildTree(folders, { compare: compareByName }), [folders]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  // Drop stale ids from the collapsed set after folder changes.
  useEffect(() => {
    const valid = new Set(folders.map((folder) => folder.id));
    setCollapsed((prev) => {
      const next = new Set<string>();
      let changed = false;
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [folders]);

  const toggle = (id: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="kf-tree-panel" data-testid="folder-tree">
      {!hideHeader ? (
        <div className="kf-tree-head">
          <span className="kf-tree-title">
            <IconFolders size={16} aria-hidden="true" />
            文件夹
          </span>
          <Tooltip label="新建文件夹">
            <ActionIcon
              variant="light"
              color="jade"
              size="sm"
              aria-label="新建文件夹"
              onClick={onCreateRoot}
              data-testid="new-folder-button"
            >
              <IconPlus size={16} />
            </ActionIcon>
          </Tooltip>
        </div>
      ) : null}

      <button
        type="button"
        className="kf-tree-root"
        aria-current={!activeTrash && activeFolderId === null ? 'page' : undefined}
        onClick={() => onSelectFolder(null)}
      >
        <IconFolders size={16} stroke={1.7} aria-hidden="true" />
        <span className="kf-grow kf-truncate">全部资料</span>
        {typeof totalCount === 'number' ? <span className="kf-tree-count kf-tnum">{totalCount}</span> : null}
      </button>

      {tree.length === 0 ? (
        <div className="kf-tree-empty">
          <span>还没有文件夹</span>
          <button type="button" className="kf-inline-link kf-small" onClick={onCreateRoot}>
            <IconFolderPlus size={14} aria-hidden="true" />
            新建文件夹
          </button>
        </div>
      ) : (
        <ul role="tree" aria-label="文件夹树" className="kf-tree-rootlist">
          {tree.map((node) => (
            <FolderNode
              key={node.node.id}
              node={node}
              activeFolderId={activeFolderId}
              collapsed={collapsed}
              onToggle={toggle}
              onSelectFolder={onSelectFolder}
              onCreateChild={onCreateChild}
              onRename={onRename}
              onMove={onMove}
              onDelete={onDelete}
            />
          ))}
        </ul>
      )}

      <div className="kf-tree-sep" />
      <button
        type="button"
        className="kf-tree-root kf-tree-root--trash"
        aria-current={activeTrash ? 'page' : undefined}
        onClick={onSelectTrash}
      >
        <IconTrash size={16} stroke={1.7} aria-hidden="true" />
        <span className="kf-grow kf-truncate">回收站</span>
        {typeof trashCount === 'number' && trashCount > 0 ? (
          <span className="kf-tree-count kf-tnum">{trashCount}</span>
        ) : null}
      </button>
    </div>
  );
}

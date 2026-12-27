import { Link } from 'react-router-dom';
import { Button, Group } from '@mantine/core';
import { IconArrowLeft, IconCompass } from '@tabler/icons-react';
import { EmptyState } from '../components/States';

export function NotFoundPage() {
  return (
    <div className="kf-page kf-page--narrow">
      <div className="kf-card" style={{ marginTop: '8vh' }}>
        <EmptyState
          icon={<IconCompass size={28} stroke={1.6} />}
          title="没有找到这个页面"
          description="链接可能已失效，或者该内容已被移动。你可以回到知识库首页，或前往全部资料继续浏览。"
          action={
            <Group gap="sm">
              <Button component={Link} to="/" leftSection={<IconArrowLeft size={16} />}>
                返回知识库首页
              </Button>
              <Button component={Link} to="/library" variant="light">
                打开全部资料
              </Button>
            </Group>
          }
        />
      </div>
    </div>
  );
}

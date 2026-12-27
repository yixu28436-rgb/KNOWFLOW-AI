import { test, expect } from '../helpers/test';
import { e2e } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';

/**
 * Knowledge graph:
 *  - SVG graph renders real nodes from documents, collections, tags and the
 *    AI-extracted entities (from 08-ai-extraction) — no demo nodes;
 *  - manual entity creation + manual relation (origin=user, confirmed=true);
 *  - confirming an AI relation (origin=ai → user-confirmed) via the UI;
 *  - re-running AI extraction must NOT overwrite the user-confirmed relation,
 *    user-confirmed taxonomy or manual cards.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

test.describe('知识图谱', () => {
  test('图谱视图展示真实节点（资料/分类/标签/AI 实体），无演示数据', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    await page.goto('/graph');
    await expect(page.getByRole('heading', { name: '知识图谱' })).toBeVisible();
    const svg = page.getByTestId('graph-svg');
    await expect(svg).toBeVisible({ timeout: 25_000 });

    // Real node types rendered from data (documents, collections, tags, AI entities).
    await expect(svg.getByRole('button', { name: /^资料：/ }).first()).toBeVisible();
    await expect(svg.getByRole('button', { name: /^分类：/ }).first()).toBeVisible();
    await expect(svg.getByRole('button', { name: /^标签：/ }).first()).toBeVisible();
    await expect(svg.getByRole('button', { name: /^实体：KnowFlow E2E 知识库/ })).toBeVisible();
    await expect(svg.getByRole('button', { name: /^实体：再平衡规则/ })).toBeVisible();

    // Overview panel reports counts (nodes/edges/entities) and the legend.
    const detail = page.getByTestId('graph-detail');
    await expect(detail.getByText('当前节点')).toBeVisible();
    await expect(detail.getByText('实体总数')).toBeVisible();
    await expect(detail.getByText('资料').first()).toBeVisible();
    await expect(detail.getByText('实体').first()).toBeVisible();

    // API graph data agrees with the UI: AI entities/relations are present and
    // namespaced; document mentions connect documents to entities.
    const graph = await api.getOk<{
      nodes: { id: string; type: string; label: string; documentId?: string }[];
      edges: { id: string; source: string; target: string; type: string }[];
    }>('/api/graph', { limit: 200 });
    expect(graph.nodes.some((n) => n.id.startsWith('doc:'))).toBe(true);
    expect(graph.nodes.some((n) => n.id.startsWith('collection:'))).toBe(true);
    expect(graph.nodes.some((n) => n.id.startsWith('tag:'))).toBe(true);
    const aiEntity = graph.nodes.find((n) => n.type === 'entity' && n.label === 'KnowFlow E2E 知识库');
    expect(aiEntity, 'AI entity node').toBeTruthy();
    expect(graph.edges.some((e) => e.type === 'mentions' && e.target === aiEntity!.id)).toBe(true);
    expect(graph.edges.some((e) => e.type === 'entity_relation')).toBe(true);

    // Node limit is enforced and reported via `truncated`.
    const limited = await api.getOk<{ nodes: unknown[]; truncated: boolean }>('/api/graph', { limit: 4 });
    expect(limited.nodes.length).toBeLessThanOrEqual(4);
    expect(limited.truncated).toBe(true);
  });

  test('手动实体/关系、确认 AI 关系，并验证再次 AI 抽取不会覆盖用户确认的数据', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    // ---- Create two manual entities via the UI ----------------------------
    await page.goto('/graph');
    await expect(page.getByTestId('graph-svg')).toBeVisible({ timeout: 25_000 });

    const createEntity = async (name: string): Promise<void> => {
      await page.getByTestId('new-entity').click();
      const nameInput = page.getByLabel(/^实体名称/);
      await expect(nameInput).toBeVisible();
      await nameInput.fill(name);
      const typeInput = page.getByRole('combobox', { name: /^实体类型/ });
      await typeInput.fill('概念');
      await page.getByTestId('entity-submit').click();
      await expect
        .poll(
          async () =>
            (
              await api.getOk<{ items: { name: string; origin: string; confirmed: boolean }[] }>('/api/graph/entities', {
                q: name,
                limit: 50,
              })
            ).items.some((item) => item.name === name && item.origin === 'user' && item.confirmed === true),
          { timeout: 20_000, message: `manual entity ${name}` },
        )
        .toBe(true);
    };

    const entityA = e2e.entityName;
    const entityB = `${e2e.entityName}B`;
    await createEntity(entityA);
    await expect(page.getByTestId('entity-detail')).toBeVisible();
    await createEntity(entityB);
    await expect(page.getByTestId('entity-detail')).toBeVisible();

    // ---- Add a manual relation A → B --------------------------------------
    await page.getByRole('tab', { name: /实体管理/ }).click();
    await page.getByRole('button', { name: `查看实体「${entityA}」的详情与关系` }).click();
    const entityDetail = page.getByTestId('entity-detail');
    await expect(entityDetail.getByRole('heading', { name: entityA })).toBeVisible();

    await entityDetail.getByLabel('关联实体').click();
    await page.getByRole('option', { name: new RegExp(entityB) }).click();
    await entityDetail.getByLabel('关系类型').fill(e2e.relationType);
    await page.getByTestId('add-relation').click();

    await expect(entityDetail.getByRole('button', { name: `查看实体「${entityB}」的详情` })).toBeVisible({ timeout: 20_000 });
    const entities = await api.getOk<{ items: { id: string; name: string }[] }>('/api/graph/entities', {
      q: entityA,
      limit: 50,
    });
    const a = entities.items.find((item) => item.name === entityA)!;
    const b = entities.items.find((item) => item.name === entityB)!;
    expect(a && b).toBeTruthy();
    const manualRelations = await api.getOk<{
      items: { id: string; relationType: string; origin: string; confirmed: boolean; targetEntityId: string }[];
    }>('/api/graph/relations', { entityId: a.id, limit: 50 });
    const manual = manualRelations.items.find((r) => r.relationType === e2e.relationType && r.targetEntityId === b.id);
    expect(manual, 'manual relation created').toBeTruthy();
    expect(manual!.origin).toBe('user');
    expect(manual!.confirmed).toBe(true);

    // ---- Confirm an AI-extracted relation via the UI -----------------------
    await page.getByTestId('entity-search').fill('KnowFlow E2E 知识库');
    await page.getByRole('button', { name: '查看实体「KnowFlow E2E 知识库」的详情与关系' }).click();
    const aiDetail = page.getByTestId('entity-detail');
    await expect(aiDetail.getByRole('heading', { name: 'KnowFlow E2E 知识库' })).toBeVisible();
    await expect(aiDetail.getByText('AI 建议 · 待确认').first()).toBeVisible();
    const confirmButton = aiDetail.getByTestId('confirm-relation').first();
    await expect(confirmButton).toBeVisible();
    await confirmButton.click();
    await expect(confirmButton).toHaveCount(0, { timeout: 20_000 });

    const aiEntityId = (
      await api.getOk<{ items: { id: string; name: string }[] }>('/api/graph/entities', {
        q: 'KnowFlow E2E 知识库',
        limit: 50,
      })
    ).items.find((item) => item.name === 'KnowFlow E2E 知识库')!.id;
    await expect
      .poll(
        async () => {
          const rels = await api.getOk<{ items: { relationType: string; origin: string; confirmed: boolean }[] }>(
            '/api/graph/relations',
            { entityId: aiEntityId, limit: 50 },
          );
          return rels.items.some((r) => r.relationType === '包含' && r.confirmed === true && r.origin === 'user');
        },
        { timeout: 20_000, message: 'AI relation confirmed by user' },
      )
      .toBe(true);

    // ---- Re-run AI extraction: user-confirmed data must survive -----------
    const doc = await api.documentByFilename('meeting-notes.txt');
    const trigger = await api.send<{ jobId: string }>('POST', `/api/documents/${doc.id}/process`, {
      data: { mode: 'ai' },
    });
    expect([200, 202]).toContain(trigger.status);
    const jobId = (trigger.data as { jobId?: string }).jobId;
    if (jobId) {
      const job = await api.waitForJob(jobId, { timeoutMs: 120_000, label: 'AI re-extraction job' });
      expect(job.status).toBe('succeeded');
    }
    const after = await api.waitForDocument(doc.id, (d) => d.aiStatus === 'ready', {
      timeoutMs: 60_000,
      label: 'AI re-extraction ready',
    });

    // Confirmed relation survived the re-extraction and stays user-confirmed.
    const relsAfter = await api.getOk<{
      items: { relationType: string; origin: string; confirmed: boolean; targetEntityId: string }[];
    }>('/api/graph/relations', { entityId: aiEntityId, limit: 50 });
    expect(
      relsAfter.items.some((r) => r.relationType === '包含' && r.origin === 'user' && r.confirmed === true),
      'user-confirmed AI relation preserved across re-extraction',
    ).toBe(true);

    // User-confirmed taxonomy remains user-confirmed; AI suggestions stay unconfirmed.
    const userCollection = after.collections.find((c) => c.name === e2e.collectionName);
    expect(userCollection?.origin).toBe('user');
    expect(userCollection?.confirmed).toBe(true);
    const userTag = after.tags.find((t) => t.name === e2e.tagName);
    expect(userTag?.origin).toBe('user');
    expect(userTag?.confirmed).toBe(true);
    const aiTag = after.tags.find((t) => t.name === 'E2E-AI标签');
    expect(aiTag, 'AI tag suggestion still present').toBeTruthy();
    expect(aiTag!.origin).toBe('ai');
    expect(aiTag!.confirmed).toBe(false);

    // Manual card from 08 is still there.
    const cards = await api.getOk<{ items: { front: string; origin: string }[] }>(
      `/api/review/cards?documentId=${doc.id}&pageSize=100`,
    );
    expect(cards.items.some((c) => c.front.includes('手工卡片') && c.origin === 'user')).toBe(true);
  });
});

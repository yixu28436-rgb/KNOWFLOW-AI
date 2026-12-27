import { test, expect } from '../helpers/test';
import { e2e } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';
import { mockAi } from '../helpers/mock';

/**
 * AI knowledge extraction through the real worker + test-only mock provider.
 *
 * Runs after the local mock chat model is configured (06/07). The mock's
 * "rich" extraction mode returns a full schema-valid payload with C# chunk
 * sources, a verbatim card quote, entities/relations and AI category/tag
 * suggestions. This verifies:
 *  - document analysis fields (summary/keyPoints/keywords/terms/keyData);
 *  - AI-generated review cards with source quotes, while a pre-existing USER
 *    card is preserved;
 *  - AI taxonomy suggestions (origin=ai, confirmed=false) never overwrite
 *    user-confirmed taxonomy (origin=user, confirmed=true);
 *  - AI entities/relations appear in the graph as unconfirmed suggestions.
 *
 * No real model or external network is used.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

test.describe('AI 知识抽取（worker + mock 提供方）', () => {
  test('重新分析 AI：摘要/要点/卡片/实体/关系写入，且不覆盖用户已确认的归类与手工卡片', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    await mockAi.reset();
    await mockAi.setExtractionMode('rich');

    const doc = await api.documentByFilename('meeting-notes.txt');
    expect(doc.aiStatus).toBe('not_configured');
    // The doc already has user-confirmed taxonomy from 04-organize.
    const beforeUserCollection = doc.collections.find((c) => c.name === e2e.collectionName);
    const beforeUserTag = doc.tags.find((t) => t.name === e2e.tagName);
    expect(beforeUserCollection, 'user-confirmed collection from 04').toBeTruthy();
    expect(beforeUserCollection!.origin).toBe('user');
    expect(beforeUserTag, 'user-confirmed tag from 04').toBeTruthy();
    expect(beforeUserTag!.origin).toBe('user');

    // A manually created card must survive AI extraction.
    const manualCard = await api.postOk<{ id: string; origin: string }>('/api/review/cards', {
      documentId: doc.id,
      front: '手工卡片（E2E）：这篇资料的主题是什么？',
      back: '手工卡片答案：知识库导入与检索体验。',
    });
    expect(manualCard.origin).toBe('user');

    // Trigger AI extraction explicitly (the worker runs in-process).
    const trigger = await api.send<{ jobId?: string }>('POST', `/api/documents/${doc.id}/process`, {
      data: { mode: 'ai' },
    });
    expect([200, 202]).toContain(trigger.status);
    expect((trigger.data as { jobId?: string }).jobId).toBeTruthy();

    const analyzed = await api.waitForDocument(
      doc.id,
      (d) => d.aiStatus === 'ready' && ['ready', 'partial'].includes(d.processingStatus),
      { timeoutMs: 120_000, label: 'AI extraction ready' },
    );
    expect(analyzed.aiStatus).toBe('ready');
    expect(analyzed.processingStatus).toBe('ready');
    expect(analyzed.aiStatus).not.toBe('failed');

    // ---- document analysis fields ---------------------------------------------
    expect((analyzed.summary ?? '').length).toBeGreaterThan(10);
    expect(analyzed.summary ?? '').toContain('KnowFlow E2E');
    expect(analyzed.keyPoints.length).toBeGreaterThanOrEqual(2);
    expect(analyzed.keyPoints.join(' ')).toMatch(/来源定位|用户确认|AI/);
    expect(analyzed.keywords).toEqual(expect.arrayContaining(['知识管理', '资产配置']));
    expect(analyzed.terms.some((t) => t.term === '再平衡')).toBe(true);
    expect(analyzed.keyData.some((k) => k.label === '再平衡阈值')).toBe(true);
    expect(analyzed.analysisModel, 'analysis model recorded').toBeTruthy();
    expect(analyzed.analyzedAt, 'analyzedAt recorded').toBeTruthy();

    // ---- AI taxonomy suggestions, user-confirmed rows untouched ---------------
    const stillUserCollection = analyzed.collections.find((c) => c.name === e2e.collectionName);
    expect(stillUserCollection, 'confirmed collection still present').toBeTruthy();
    expect(stillUserCollection!.origin).toBe('user');
    expect(stillUserCollection!.confirmed).toBe(true);

    const aiCollection = analyzed.collections.find((c) => c.name === '资产配置');
    expect(aiCollection, 'AI category suggestion 资产配置').toBeTruthy();
    expect(aiCollection!.origin).toBe('ai');
    expect(aiCollection!.confirmed).toBe(false);

    const stillUserTag = analyzed.tags.find((t) => t.name === e2e.tagName);
    expect(stillUserTag, 'confirmed tag still present').toBeTruthy();
    expect(stillUserTag!.origin).toBe('user');
    expect(stillUserTag!.confirmed).toBe(true);

    const aiTag = analyzed.tags.find((t) => t.name === 'E2E-AI标签');
    expect(aiTag, 'AI tag suggestion E2E-AI标签').toBeTruthy();
    expect(aiTag!.origin).toBe('ai');
    expect(aiTag!.confirmed).toBe(false);

    // ---- AI cards + preserved manual card -------------------------------------
    const cards = await api.getOk<{
      items: {
        id: string;
        documentId: string;
        front: string;
        back: string;
        origin: 'ai' | 'user';
        sourceQuote: string | null;
        dueAt: string | null;
      }[];
      total: number;
    }>(`/api/review/cards?documentId=${doc.id}&pageSize=100`);
    expect(cards.items.some((c) => c.id === manualCard.id && c.origin === 'user'), 'manual card preserved').toBe(true);
    const aiCards = cards.items.filter((c) => c.origin === 'ai');
    expect(aiCards.length).toBeGreaterThanOrEqual(2);
    for (const card of aiCards) {
      expect(card.documentId).toBe(doc.id);
      expect(card.front.length).toBeGreaterThan(0);
      expect(card.back.length).toBeGreaterThan(0);
    }
    expect(aiCards.some((c) => (c.sourceQuote ?? '').length > 0), 'AI card has a source quote').toBe(true);

    // The card quote is a verbatim substring of a stored source chunk.
    const preview = await api.getOk<{ chunks: { content: string }[] }>(`/api/documents/${doc.id}/preview`);
    const quotedCard = aiCards.find((c) => (c.sourceQuote ?? '').length > 0)!;
    expect(
      preview.chunks.some((chunk) => chunk.content.includes(quotedCard.sourceQuote!)),
      'card sourceQuote is present in a document chunk',
    ).toBe(true);

    // ---- AI entities + relations (unconfirmed suggestions) ---------------------
    const entities = await api.getOk<{
      items: { id: string; name: string; entityType: string; origin: string; confirmed: boolean }[];
    }>('/api/graph/entities', { q: 'KnowFlow E2E 知识库', limit: 50 });
    const entity = entities.items.find((item) => item.name === 'KnowFlow E2E 知识库');
    expect(entity, 'AI entity 知识库').toBeTruthy();
    expect(entity!.origin).toBe('ai');
    expect(entity!.confirmed).toBe(false);

    const relations = await api.getOk<{
      items: {
        id: string;
        sourceEntityId: string;
        targetEntityId: string;
        relationType: string;
        origin: string;
        confirmed: boolean;
      }[];
    }>('/api/graph/relations', { entityId: entity!.id, limit: 50 });
    const relation = relations.items.find((r) => r.relationType === '包含' && r.origin === 'ai');
    expect(relation, 'AI relation 包含').toBeTruthy();
    expect(relation!.confirmed).toBe(false);
    expect(relation!.sourceEntityId).toBe(entity!.id);

    // Graph API exposes the same AI suggestions for the document scope.
    const graph = await api.getOk<{
      nodes: { id: string; type: string; label: string }[];
      edges: { id: string; source: string; target: string; type: string; origin?: string; confirmed?: boolean }[];
    }>('/api/graph', { documentId: doc.id, limit: 200 });
    expect(graph.nodes.some((n) => n.type === 'entity' && n.label === 'KnowFlow E2E 知识库')).toBe(true);
    expect(graph.edges.some((e) => e.type === 'mentions')).toBe(true);

    // No fake source ids leak into stored analysis; the mock only used C1.
    const extractedText = JSON.stringify([analyzed.summary, analyzed.keyPoints, analyzed.keyData, analyzed.terms]);
    expect(extractedText).not.toContain('C99');
    expect(extractedText).not.toContain('S99');
  });
});

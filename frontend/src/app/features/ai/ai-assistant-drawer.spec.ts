import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import {
  AiAssistantApi,
  AiChatResponse,
  AiChatStore,
  AiStatusResponse,
} from '../../core/ai/ai-assistant.api';
import { AuthService } from '../../core/auth/auth.service';
import { AiAssistantDrawer } from './ai-assistant-drawer';
import { parseMarkdownBlocks } from './ai-markdown';

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

const configuredStatus: AiStatusResponse = {
  enabled: true,
  configured: true,
  model: 'gemini-3.5-flash-lite',
  today: '2026-10-13',
  currencySymbol: 'L.E',
  allowedTools: ['get_sales_overview', 'get_stock_and_low_inventory'],
  suggestedPrompts: [
    {
      titleEn: 'Last 7 days sales & profit',
      titleAr: 'ملخص مبيعات وأرباح آخر ٧ أيام',
      prompt: 'ملخص مبيعات آخر 7 أيام',
      domainEn: 'Sales',
      domainAr: 'المبيعات',
    },
    {
      titleEn: 'Low-stock materials',
      titleAr: 'الخامات اللي قربت تخلص',
      prompt: 'الخامات اللي قربت تخلص',
      domainEn: 'Stock',
      domainAr: 'المخزون',
    },
  ],
  branchScope: {
    isMultiBranch: true,
    isLockedToBranch: false,
    activeBranchId: 'b-main',
    activeBranchName: 'Main Branch',
    activeBranchNameAr: 'الفرع الرئيسي',
  },
};

const sampleReply: AiChatResponse = {
  reply: [
    '## ملخص المبيعات (07 Oct – 13 Oct)',
    '',
    '- إجمالي المبيعات: **L.E 12,500.00**',
    '- نسبة تكلفة الطعام: `28.4%`',
    '',
    '| الصنف | المبيعات | التكلفة % |',
    '| --- | --- | --- |',
    '| Margherita | L.E 4,200 | 26.5% |',
  ].join('\n'),
  toolsUsed: [
    { toolName: 'get_sales_overview', domainEn: 'Sales', domainAr: 'المبيعات', scopeNote: '07 Oct – 13 Oct' },
    { toolName: 'get_supplier_price_comparison', domainEn: 'Supplier Prices', domainAr: 'أسعار الموردين', scopeNote: '15 Jul – 13 Oct' },
    { toolName: 'get_live_pos_sales', domainEn: 'Live POS', domainAr: 'مبيعات الكاشير', scopeNote: '13 Oct · Live' },
  ],
  model: 'gemini-3.5-flash-lite',
  configured: true,
};

describe('the Gemini AI Assistant drawer', () => {
  const api = { status: vi.fn(), chat: vi.fn() };
  const me = signal<{ fullName: string } | null>({ fullName: 'Omar' });

  async function render() {
    TestBed.configureTestingModule({
      providers: [
        { provide: AiAssistantApi, useValue: api },
        { provide: AuthService, useValue: { me } },
      ],
    });
    const store = TestBed.inject(AiChatStore);
    const fixture = TestBed.createComponent(AiAssistantDrawer);
    store.openDrawer();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, store, el: fixture.nativeElement as HTMLElement };
  }

  beforeEach(() => {
    me.set({ fullName: 'Omar' });
    api.status.mockReset().mockReturnValue(of(configuredStatus));
    api.chat.mockReset().mockReturnValue(of(sampleReply));
  });

  it('opens with starter chips, sends a prompt, renders DOM-safe markdown/tables + tool badges, copies replies, and resets on New Chat', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const { fixture, el } = await render();

    expect(el.querySelector('.drawer')).not.toBeNull();
    expect(el.querySelector('.setup-banner')).toBeNull();
    const chips = [...el.querySelectorAll<HTMLButtonElement>('.starter-chip')];
    expect(chips).toHaveLength(2);
    expect(text(chips[0])).toContain('ملخص مبيعات وأرباح آخر ٧ أيام');

    chips[0].click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.chat).toHaveBeenCalledWith({ message: 'ملخص مبيعات آخر 7 أيام', history: [] });
    expect(el.querySelectorAll('.msg')).toHaveLength(2);
    expect(el.querySelector('.md-body strong')?.textContent).toBe('L.E 12,500.00');
    expect(el.querySelector('.md-body code')?.textContent).toBe('28.4%');
    expect(el.querySelectorAll('.md-table-wrap tbody tr')).toHaveLength(1);
    const badges = [...el.querySelectorAll('.tool-badge')].map(text);
    expect(badges[0]).toContain('Sales');
    expect(badges[1]).toContain('Supplier Prices');
    expect(badges[2]).toContain('Live POS');

    // One-click copy button copies the full assistant reply cleanly.
    const copyBtn = el.querySelector<HTMLButtonElement>('.copy-btn')!;
    copyBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledWith(sampleReply.reply);
    expect(text(copyBtn)).toContain('Copied');

    // New Chat clears the conversation back to starter chips.
    el.querySelector<HTMLButtonElement>('.new-chat-btn')!.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('.msg')).toHaveLength(0);
    expect(el.querySelectorAll('.starter-chip')).toHaveLength(2);
  });

  it('shows a clean setup banner when Gemini API key is not configured yet', async () => {
    api.status.mockReturnValue(of({ ...configuredStatus, configured: false }));
    const { el } = await render();

    expect(text(el.querySelector('.setup-banner')!)).toContain('Gemini__ApiKey');
  });

  it('parses markdown safely without HTML injection', () => {
    const blocks = parseMarkdownBlocks('Hello **world** <script>alert(1)</script>');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe('paragraph');
  });
});

import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { LiveFlow, LiveSalesApi, LiveSalesDashboard } from '../../core/costing/live-sales';
import { LiveSalesPage } from './live-sales-page';

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

const flow: LiveFlow = {
  gross: 1000, voids: 60, discounts: 40, netSales: 900, service: 60, vat: 134.4, collected: 1094.4,
  cash: 500, card: 300, wallet: 0, aggregators: 250, credit: 44.4, cashExpenses: 50, netCash: 450,
};

function aDashboard(overrides: Partial<LiveSalesDashboard> = {}): LiveSalesDashboard {
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, ordersCount: h === 13 ? 5 : 0, netSales: h === 13 ? 900 : 0, grandTotal: h === 13 ? 1094.4 : 0 }));
  return {
    status: 'Live', from: '2026-11-22', to: '2026-11-22', isLive: true, asOfUtc: '2026-11-22T11:00:00Z', snapshotAtUtc: '2026-11-22T11:00:00Z', message: null,
    branch: 'Tanta',
    kpis: {
      grandTotal: 1094.4, netSales: 900, ordersCount: 8, averageCheck: 136.8, openChecksCount: 2, openChecksTotal: 230, vat: 134.4, vatPercent: 14, service: 60,
      servicePercent: 12, totalExpenses: 350, cashExpenses: 50, netCashRemaining: 450, expectedCashInDrawer: 950, estimatedCogs: 420, estimatedGrossProfit: 480,
      foodCostPercent: 48.8, foodCostTargetPercent: 30, costedRevenueShare: 95.6, grandTotalVsYesterday: 12.4, grandTotalVsLastWeek: -4.1, netSalesVsYesterday: 10,
    },
    flow,
    pos: {
      businessDate: '2026-11-22', asOfUtc: '2026-11-22T11:00:00Z', isLive: true, openShiftsCount: 1, openChecksCount: 2, openChecksTotal: 230,
      sales: { grossSales: 940, discountsTotal: 40, voidsTotal: 60, voidsCount: 3, netSales: 900, guestsCount: 14, ordersCount: 8 },
      payments: { cash: 500, card: 300, wallet: 0, staffMeals: 44.4, aggregatorsTotal: 250, aggregators: [{ platform: 'Talabat', orders: 2, total: 250, commissionPercent: 20, commission: 50, net: 200 }],
        creditInvoices: 300, other: 44.4 },
      channels: { dineIn: { count: 4, total: 600, sharePercent: 54.8 }, takeaway: { count: 2, total: 244.4, sharePercent: 22.3 }, delivery: { count: 0, total: 0, sharePercent: 0 },
        aggregators: { count: 2, total: 250, sharePercent: 22.8 } },
      categories: [], hourly: hours, yesterdayHourly: hours,
    },
    items: [
      { itemCode: '7001', itemName: 'Burger', itemNameAr: 'برجر', sizeName: null, categoryName: 'Food', qtySold: 6, netRevenue: 580, sharePercent: 64.4, hasRecipe: true,
        estimatedCost: 240, estimatedMargin: 340, foodCostPercent: 41.4 },
      { itemCode: '9003', itemName: 'Cola', itemNameAr: 'كولا', sizeName: null, categoryName: 'Drinks', qtySold: 2, netRevenue: 40, sharePercent: 4.4, hasRecipe: false,
        estimatedCost: null, estimatedMargin: null, foodCostPercent: null },
    ],
    expenses: [
      { id: 'e1', atUtc: null, time: '13:05', description: 'Ice', category: 'Expense · مصروف', amount: 50, recordedBy: 'Mona', source: 'POS', isCash: true },
      { id: 'e2', atUtc: null, time: '16:00', description: 'Gas cylinder', category: 'Utilities', amount: 80, recordedBy: 'Boss', source: 'Costing (voucher)', isCash: true },
    ],
    expenseCategories: [{ category: 'Utilities', count: 1, amount: 80 }, { category: 'Expense · مصروف', count: 1, amount: 50 }],
    alerts: [{ kind: 'food-cost', severity: 'critical', en: 'Estimated food cost 48.8% is above the 30% target.', ar: 'تكلفة الخامات أعلى من الهدف.' }],
    ...overrides,
  };
}

describe('the live daily sales dashboard', () => {
  const get = vi.fn();

  async function render() {
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: LiveSalesApi, useValue: { get } }] });
    const fixture = TestBed.createComponent(LiveSalesPage);
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await settle();
    return { el, settle, page: fixture.componentInstance };
  }

  beforeEach(() => get.mockReset().mockReturnValue(of(aDashboard())));

  it('shows today live: the key figures with their changes, the alerts, the items and every expense', async () => {
    const { el } = await render();
    expect(get).toHaveBeenCalledWith(expect.any(String), expect.any(String), true);
    expect(text(el.querySelector('.pill')!)).toContain('Live · مباشر');
    const kpis = [...el.querySelectorAll('.kpi')].map(text);
    expect(kpis[0]).toContain('+12.4% ▲ vs yesterday');
    expect(kpis[0]).toContain('-4.1% ▼ vs last week');
    expect(kpis[2]).toContain('2');
    expect(kpis[3]).toContain('VAT 14% & service 12%');
    expect(text(el.querySelector('.alerts')!)).toContain('above the 30% target');
    // The money flow chart is gone; the payments and channels stay.
    expect(el.querySelector('app-money-flow')).toBeNull();
    expect(text(el)).not.toContain('Money flow');
    expect([...el.querySelectorAll('.top .name')].map(text)).toEqual(['Burger', 'Cola']);
    const expenseRows = [...el.querySelectorAll('section.card:last-of-type tbody tr, .card tbody tr')].map(text);
    expect(expenseRows.some((r) => r.includes('Gas cylinder') && r.includes('Costing (voucher)'))).toBe(true);
  });

  it('breaks the day\'s POS discounts down by name: the named ones, the cashiers\' own, the points', async () => {
    const day = aDashboard();
    get.mockReturnValue(of({
      ...day,
      pos: {
        ...day.pos!,
        discounts: [
          { ruleId: 'r1', name: 'Owner', nameAr: 'أونر', kind: 'Rule', count: 2, amount: 300 },
          { ruleId: null, name: 'Hospitality', nameAr: null, kind: 'Manual', count: 1, amount: 25 },
          { ruleId: null, name: 'Points redeemed', nameAr: 'نقاط مستبدلة', kind: 'Points', count: 1, amount: 10 },
        ],
      },
    }));
    const { el } = await render();
    const card = el.querySelector('section.card.discounts')!;
    expect(text(card.querySelector('h2')!)).toBe('POS Discounts Breakdown · تفاصيل خصومات نقطة البيع');
    // Each cell (the Arabic names on lines of their own).
    expect([...card.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map(text))).toEqual([
      ['Ownerأونر', 'Named discount خصم جاهز', '2', 'L.E 300.00'],
      ['Hospitality', "Cashier's own خصم يدوي", '1', 'L.E 25.00'],
      ['Points redeemedنقاط مستبدلة', 'Points نقاط', '1', 'L.E 10.00'],
    ]);
    expect([...card.querySelectorAll('tfoot th')].map(text)).toEqual(["The day's discounts · إجمالي الخصومات", '4', 'L.E 335.00']);
  });

  it('shows no discounts card on a day with none', async () => {
    const { el } = await render();
    expect(el.querySelector('section.card.discounts')).toBeNull();
  });

  it('shows the last snapshot in amber when the POS cannot be reached, and asks to link it when it is not', async () => {
    get.mockReturnValue(of(aDashboard({ status: 'Cached', message: 'The POS cannot be reached. Showing the last snapshot, from 12:58:10.' })));
    const { el, page, settle } = await render();
    expect(text(el.querySelector('.banner.amber')!)).toContain('last snapshot');
    expect(text(el.querySelector('.pill')!)).toContain('Snapshot');

    get.mockReturnValue(of(aDashboard({ status: 'NotLinked', kpis: null, flow: null, pos: null, items: [], expenses: [], alerts: [], message: 'Link the POS.' })));
    await page.load();
    await settle();
    expect(text(el.querySelector('.banner.info')!)).toContain('Settings → POS integration');
    expect(el.querySelector('.kpi')).toBeNull();
  });

  it('keeps the figures shown when Costing itself cannot be reached, and reads a week as one', async () => {
    const { el, page, settle } = await render();
    get.mockReturnValue(throwError(() => new Error('offline')));
    await page.load();
    await settle();
    expect(el.querySelectorAll('.kpi').length).toBe(7);
    expect(el.querySelector('.banner.amber')).not.toBeNull();

    get.mockReset().mockReturnValue(of(aDashboard({ isLive: false, from: '2026-11-16', days: [{ date: '2026-11-16', grandTotal: 900, netSales: 800, ordersCount: 6, averageCheck: 150 }] })));
    [...el.querySelectorAll<HTMLButtonElement>('.chip')].find((b) => text(b).includes('Last 7 days'))!.click();
    await settle();
    const [from, to, compare] = get.mock.lastCall!;
    expect([compare, from < to]).toEqual([false, true]);
    expect(text(el.querySelector('.pill')!)).toContain('Range');
  });
});

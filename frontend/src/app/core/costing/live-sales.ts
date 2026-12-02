import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

// Reports → Live daily sales & cash flow (GET /api/reports/live-daily): the chosen branch's day read
// live from its POS by Costing's server (the key never reaches the browser), with Costing's own
// expenses (each once) and its recipes' cost.

export type LiveSalesStatus = 'Live' | 'Cached' | 'NotLinked' | 'Unreachable';

export interface LiveKpis {
  grandTotal: number;
  netSales: number;
  ordersCount: number;
  averageCheck: number;
  openChecksCount: number;
  openChecksTotal: number;
  vat: number;
  vatPercent: number;
  service: number;
  servicePercent: number;
  totalExpenses: number;
  cashExpenses: number;
  netCashRemaining: number;
  expectedCashInDrawer: number;
  estimatedCogs: number;
  estimatedGrossProfit: number;
  foodCostPercent: number | null;
  foodCostTargetPercent: number;
  costedRevenueShare: number;
  grandTotalVsYesterday: number | null;
  grandTotalVsLastWeek: number | null;
  netSalesVsYesterday: number | null;
}

// The day's money from the first pound to what is left.
export interface LiveFlow {
  gross: number;
  voids: number;
  discounts: number;
  netSales: number;
  service: number;
  vat: number;
  collected: number;
  cash: number;
  card: number;
  wallet: number;
  aggregators: number;
  credit: number;
  cashExpenses: number;
  netCash: number;
}

export interface LiveItemCost {
  itemCode: string;
  itemName: string;
  itemNameAr: string | null;
  sizeName: string | null;
  categoryName: string;
  qtySold: number;
  netRevenue: number;
  sharePercent: number;
  hasRecipe: boolean;
  estimatedCost: number | null;
  estimatedMargin: number | null;
  foodCostPercent: number | null;
}

export interface LiveExpense {
  id: string;
  atUtc: string | null;
  time: string;
  description: string;
  category: string;
  amount: number;
  recordedBy: string;
  source: string;
  isCash: boolean;
}

export interface LiveAlert {
  kind: string;
  severity: 'warning' | 'critical';
  en: string;
  ar: string;
}

export interface PosLiveChannel {
  count: number;
  total: number;
  sharePercent: number;
}

export interface PosLivePlatform {
  platform: string;
  orders: number;
  total: number;
  commissionPercent: number;
  commission: number;
  net: number;
}

export interface PosLiveHour {
  hour: number;
  ordersCount: number;
  netSales: number;
  grandTotal: number;
}

export interface PosLiveDay {
  businessDate: string;
  asOfUtc: string;
  isLive: boolean;
  openShiftsCount: number;
  openChecksCount: number;
  openChecksTotal: number;
  sales: { grossSales: number; discountsTotal: number; voidsTotal: number; voidsCount: number; netSales: number; guestsCount: number; ordersCount: number };
  payments: {
    cash: number;
    card: number;
    wallet: number;
    staffMeals: number;
    aggregatorsTotal: number;
    aggregators: PosLivePlatform[];
    creditInvoices: number;
    other: number;
  };
  channels: { dineIn: PosLiveChannel; takeaway: PosLiveChannel; delivery: PosLiveChannel; aggregators: PosLiveChannel };
  categories: { categoryName: string; qtySold: number; netRevenue: number; sharePercent: number }[];
  hourly: PosLiveHour[];
  yesterdayHourly?: PosLiveHour[] | null;
  oldestOpenCheckAtUtc?: string | null;
  // The day's discounts by name (تفاصيل خصومات نقطة البيع): each named one of POS → Discounts, each
  // reason a cashier typed for their own, the points redeemed.
  discounts?: PosLiveDiscount[] | null;
}

export interface PosLiveDiscount {
  ruleId: string | null;
  name: string;
  nameAr: string | null;
  kind: 'Rule' | 'Manual' | 'Points';
  count: number;
  amount: number;
}

export interface LiveDayFigures {
  date: string;
  grandTotal: number;
  netSales: number;
  ordersCount: number;
  averageCheck: number;
}

export interface LiveSalesDashboard {
  status: LiveSalesStatus;
  from: string;
  to: string;
  isLive: boolean;
  asOfUtc: string;
  snapshotAtUtc: string | null;
  message: string | null;
  branch: string | null;
  kpis: LiveKpis | null;
  flow: LiveFlow | null;
  pos: PosLiveDay | null;
  items: LiveItemCost[];
  expenses: LiveExpense[];
  expenseCategories: { category: string; count: number; amount: number }[];
  alerts: LiveAlert[];
  days?: LiveDayFigures[] | null;
}

@Injectable({ providedIn: 'root' })
export class LiveSalesApi {
  private readonly http = inject(HttpClient);

  // One day (compare: with yesterday and the same day last week), or up to 31.
  get(from: string, to: string, compare: boolean): Observable<LiveSalesDashboard> {
    return this.http.get<LiveSalesDashboard>('/api/reports/live-daily', { params: { from, to, compare } });
  }
}

import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

// POS (نقطة البيع), in Costing's sidebar (api/pos): what the restaurant's POS pulls to work by, offline:
// its named discounts, its staff (their PINs only ever sent here to be set, never read back), and which
// of the menu it shows. The menu's names, codes and prices are the Menu tab's.

export type PosDiscountType = 'Percentage' | 'FixedAmount';
export type PosDiscountScope = 'EntireCheck' | 'Categories' | 'Items';

export interface PosDiscountRule {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string | null;
  type: PosDiscountType;
  value: number;
  scope: PosDiscountScope;
  categoryIds: number[];
  itemIds: number[];
  // The categories' or items' names, for the list.
  targets: string[];
  requiresManagerPin: boolean;
  vatOnOriginalPrice: boolean;
  isActive: boolean;
  sortOrder: number;
  updatedAtUtc: string;
  updatedBy: string;
}

export type PosDiscountRuleInput = Omit<PosDiscountRule, 'id' | 'targets' | 'updatedAtUtc' | 'updatedBy'>;

export type PosUserRole = 'Manager' | 'Cashier' | 'Captain' | 'Kitchen';

export interface PosUser {
  id: string;
  name: string;
  role: PosUserRole;
  // Null: the role's own (a manager's always is).
  permissions: string[] | null;
  maxDiscountPercent: number | null;
  isActive: boolean;
  hasPin: boolean;
  pinSetAtUtc: string;
  updatedAtUtc: string;
  updatedBy: string;
}

// A PIN only to set or reset it: four digits; left out, the one there is stays.
export interface PosUserInput {
  name: string;
  role: PosUserRole;
  permissions: string[] | null;
  maxDiscountPercent: number | null;
  isActive: boolean;
  pin?: string | null;
}

export interface PosVisibilityItem {
  code: number;
  name: string;
  nameAr: string | null;
  price: number;
  sizes: number;
  pricedByAddOns: boolean;
  isCombo: boolean;
  isAvailable: boolean;
  showOnPos: boolean;
}

export interface PosVisibilityCategory {
  id: number;
  name: string;
  nameAr: string | null;
  displayOrder: number;
  showOnPos: boolean;
  items: PosVisibilityItem[];
}

export const posDiscountTypes: readonly { value: PosDiscountType; en: string; ar: string }[] = [
  { value: 'Percentage', en: 'Percentage', ar: 'نسبة' },
  { value: 'FixedAmount', en: 'Amount', ar: 'مبلغ' },
];

export const posDiscountScopes: readonly { value: PosDiscountScope; en: string; ar: string }[] = [
  { value: 'EntireCheck', en: 'Entire check', ar: 'الشيك بالكامل' },
  { value: 'Categories', en: 'Categories', ar: 'أقسام' },
  { value: 'Items', en: 'Items', ar: 'أصناف' },
];

export const posUserRoles: readonly { value: PosUserRole; en: string; ar: string }[] = [
  { value: 'Manager', en: 'Manager', ar: 'مدير' },
  { value: 'Cashier', en: 'Cashier', ar: 'كاشير' },
  { value: 'Captain', en: 'Captain', ar: 'كابتن' },
  { value: 'Kitchen', en: 'Kitchen', ar: 'المطبخ' },
];

// The POS's own permission keys (its Staff → Permissions), in its order, as a manager grants them.
export const posPermissions: readonly { key: string; en: string; ar: string; group: 'Service' | 'Shift' | 'Setup' | 'Actions' }[] = [
  { key: 'service.terminal', en: 'Terminal', ar: 'نقطة البيع', group: 'Service' },
  { key: 'service.floor', en: 'Floor plan', ar: 'الصالة', group: 'Service' },
  { key: 'service.online', en: 'Online orders', ar: 'الطلبات الأونلاين', group: 'Service' },
  { key: 'service.checks', en: 'Checks', ar: 'الشيكات', group: 'Service' },
  { key: 'service.kitchen', en: 'Kitchen screen', ar: 'شاشة المطبخ', group: 'Service' },
  { key: 'service.captain', en: "Captain's app", ar: 'تطبيق الكابتن', group: 'Service' },
  { key: 'shift.current', en: 'Current shift & Z report', ar: 'الوردية الحالية', group: 'Shift' },
  { key: 'shift.open-close', en: 'Open & close the shift', ar: 'فتح وإغلاق الوردية', group: 'Shift' },
  { key: 'shift.paid-out', en: 'Paid outs', ar: 'المصروفات', group: 'Shift' },
  { key: 'shift.past', en: 'Past shifts', ar: 'الورديات السابقة', group: 'Shift' },
  { key: 'setup.menu', en: 'Menu', ar: 'المنيو', group: 'Setup' },
  { key: 'setup.tables', en: 'Tables', ar: 'الترابيزات', group: 'Setup' },
  { key: 'setup.printers', en: 'Printers', ar: 'الطابعات', group: 'Setup' },
  { key: 'setup.pos-settings', en: 'POS settings', ar: 'إعدادات نقطة البيع', group: 'Setup' },
  { key: 'setup.void-reasons', en: 'Void reasons', ar: 'أسباب الإلغاء', group: 'Setup' },
  { key: 'setup.quick-notes', en: 'Quick notes', ar: 'الملاحظات السريعة', group: 'Setup' },
  { key: 'setup.integrations', en: 'Integrations', ar: 'الربط', group: 'Setup' },
  { key: 'users.manage', en: 'Staff', ar: 'المستخدمين', group: 'Setup' },
  { key: 'settings.manage', en: 'Company settings', ar: 'إعدادات الشركة', group: 'Setup' },
  { key: 'action.settle', en: 'Take payment', ar: 'تحصيل الحساب', group: 'Actions' },
  { key: 'action.void', en: 'Void', ar: 'الإلغاء', group: 'Actions' },
  { key: 'action.discount', en: 'Discount', ar: 'الخصم', group: 'Actions' },
  { key: 'orders.authorize', en: "Manager's yes without a PIN", ar: 'موافقة المدير دون رقم سري', group: 'Actions' },
  { key: 'reports.view', en: 'Reports', ar: 'التقارير', group: 'Actions' },
];

@Injectable({ providedIn: 'root' })
export class PosAdminApi {
  private readonly http = inject(HttpClient);

  discounts(): Observable<PosDiscountRule[]> {
    return this.http.get<PosDiscountRule[]>('/api/pos/discounts');
  }

  saveDiscount(id: string, input: PosDiscountRuleInput): Observable<PosDiscountRule> {
    return this.http.put<PosDiscountRule>(`/api/pos/discounts/${id}`, input);
  }

  deleteDiscount(id: string): Observable<void> {
    return this.http.delete<void>(`/api/pos/discounts/${id}`);
  }

  users(): Observable<PosUser[]> {
    return this.http.get<PosUser[]>('/api/pos/users');
  }

  saveUser(id: string, input: PosUserInput): Observable<PosUser> {
    return this.http.put<PosUser>(`/api/pos/users/${id}`, input);
  }

  menuVisibility(): Observable<PosVisibilityCategory[]> {
    return this.http.get<PosVisibilityCategory[]>('/api/pos/menu-visibility');
  }

  showCategory(id: number, show: boolean): Observable<PosVisibilityCategory> {
    return this.http.put<PosVisibilityCategory>(`/api/pos/menu-visibility/categories/${id}`, { show });
  }

  showItem(code: number, show: boolean): Observable<PosVisibilityItem> {
    return this.http.put<PosVisibilityItem>(`/api/pos/menu-visibility/items/${code}`, { show });
  }
}

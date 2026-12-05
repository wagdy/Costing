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
  hrEmployeeId?: string | null;
  employeeCode?: string | null;
  department?: string | null;
  email?: string | null;
  hasPassword?: boolean;
  passwordSetAtUtc?: string | null;
  externalPosUserId?: string | null;
}

// A PIN only to set or reset it: four digits; left out, the one there is stays.
export interface PosUserInput {
  name: string;
  role: PosUserRole;
  permissions: string[] | null;
  maxDiscountPercent: number | null;
  isActive: boolean;
  pin?: string | null;
  hrEmployeeId?: string | null;
  employeeCode?: string | null;
  department?: string | null;
  email?: string | null;
  password?: string | null;
}

export interface CreatePosUserFromHrInput {
  hrEmployeeId: string;
  role: PosUserRole;
  permissions: string[] | null;
  maxDiscountPercent: number | null;
  isActive: boolean;
  pin: string;
  email?: string | null;
  password?: string | null;
}

export type PosHrSource = 'Live' | 'Cached' | 'NotLinked' | 'Unreachable';

export interface PosHrEmployee {
  hrEmployeeId: string;
  name: string;
  code: string | null;
  department: string | null;
  branch: string | null;
  hasPosAccount: boolean;
  posUserName: string | null;
}

export interface PosHrEmployeesResponse {
  employees: PosHrEmployee[];
  source: PosHrSource;
  message: string | null;
  syncedAtUtc: string | null;
}

export interface PosPermissionItem {
  key: string;
  labelEn: string;
  labelAr: string;
  hintEn?: string | null;
  hintAr?: string | null;
}

export interface PosPermissionGroup {
  key: string;
  icon: string;
  titleEn: string;
  titleAr: string;
  items: PosPermissionItem[];
}

export interface PosPermissionSchema {
  groups: PosPermissionGroup[];
  roleDefaults: Record<PosUserRole, string[]>;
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
  { value: 'Cashier', en: 'Cashier', ar: 'كاشير' },
  { value: 'Captain', en: 'Captain', ar: 'كابتن' },
  { value: 'Kitchen', en: 'Kitchen', ar: 'المطبخ' },
  { value: 'Manager', en: 'Manager', ar: 'مدير' },
];

// The POS's own 5-section / 24-permission catalog (matching POS Staff → Add from HR & Permissions 1:1).
export const posPermissionGroups: readonly PosPermissionGroup[] = [
  {
    key: 'service',
    icon: 'point_of_sale',
    titleEn: 'Service',
    titleAr: 'الخدمة',
    items: [
      { key: 'service.terminal', labelEn: 'Terminal', labelAr: 'نقطة البيع' },
      { key: 'service.floor', labelEn: 'Floor plan', labelAr: 'الصالة' },
      { key: 'service.online', labelEn: 'Online orders', labelAr: 'الطلبات أونلاين' },
      { key: 'service.checks', labelEn: 'Checks & receipts', labelAr: 'الشيكات' },
      { key: 'service.kitchen', labelEn: 'Kitchen screen', labelAr: 'شاشة المطبخ' },
      { key: 'service.captain', labelEn: 'Captain', labelAr: 'الكابتن' },
    ],
  },
  {
    key: 'shift',
    icon: 'schedule',
    titleEn: 'Shift',
    titleAr: 'الوردية',
    items: [
      { key: 'shift.current', labelEn: 'Current shift & Z report', labelAr: 'الوردية الحالية وتقرير Z' },
      { key: 'shift.open-close', labelEn: 'Open & close the shift', labelAr: 'فتح وإغلاق الوردية' },
      { key: 'shift.paid-out', labelEn: 'Paid outs & invoices', labelAr: 'الصرف والفواتير' },
      { key: 'shift.past', labelEn: 'Past shifts', labelAr: 'الورديات السابقة' },
    ],
  },
  {
    key: 'setup',
    icon: 'tune',
    titleEn: 'Setup',
    titleAr: 'الإعداد',
    items: [
      { key: 'setup.menu', labelEn: 'Menu', labelAr: 'المنيو' },
      { key: 'setup.tables', labelEn: 'Tables', labelAr: 'الترابيزات' },
      { key: 'setup.printers', labelEn: 'Printers', labelAr: 'الطابعات' },
      { key: 'setup.pos-settings', labelEn: 'POS settings', labelAr: 'إعدادات البيع' },
      { key: 'setup.void-reasons', labelEn: 'Void reasons', labelAr: 'أسباب الإلغاء' },
      { key: 'setup.quick-notes', labelEn: 'Quick kitchen notes', labelAr: 'ملاحظات المطبخ' },
      { key: 'setup.integrations', labelEn: 'Integrations', labelAr: 'الربط' },
    ],
  },
  {
    key: 'staff',
    icon: 'badge',
    titleEn: 'Staff & company',
    titleAr: 'الموظفون والشركة',
    items: [
      { key: 'users.manage', labelEn: 'Staff & PINs', labelAr: 'الموظفون والأرقام السرية', hintEn: "Never a manager's account", hintAr: 'لا يشمل حسابات المديرين' },
      { key: 'settings.manage', labelEn: 'Company settings', labelAr: 'إعدادات الشركة' },
    ],
  },
  {
    key: 'actions',
    icon: 'shield',
    titleEn: 'Sensitive actions',
    titleAr: 'إجراءات حساسة',
    items: [
      { key: 'action.settle', labelEn: 'Take payment', labelAr: 'تحصيل الحساب', hintEn: 'Pay, split, print bills', hintAr: 'الدفع والفصل وطباعة الشيك' },
      { key: 'action.void', labelEn: 'Void', labelAr: 'إلغاء', hintEn: "Without it, a manager's PIN", hintAr: 'بدونها يلزم رقم المدير' },
      { key: 'action.discount', labelEn: 'Discounts', labelAr: 'الخصومات', hintEn: "Without it, a manager's PIN", hintAr: 'بدونها يلزم رقم المدير' },
      {
        key: 'orders.authorize',
        labelEn: 'Approve without a manager PIN',
        labelAr: 'الموافقة بدون رقم المدير',
        hintEn: 'Voids after the kitchen, discounts past the limit',
        hintAr: 'الإلغاء بعد المطبخ والخصم فوق الحد',
      },
      { key: 'reports.view', labelEn: 'Reports', labelAr: 'التقارير' },
    ],
  },
];

export const posPermissionKeys: readonly string[] = posPermissionGroups.flatMap((g) => g.items.map((i) => i.key));

export const posRoleDefaults: Record<PosUserRole, readonly string[]> = {
  Manager: posPermissionKeys,
  Cashier: [
    'service.terminal', 'service.floor', 'service.online', 'service.checks', 'service.kitchen', 'service.captain',
    'shift.current', 'shift.open-close', 'shift.paid-out', 'shift.past',
    'action.settle', 'action.void', 'action.discount',
  ],
  Captain: ['service.terminal', 'service.floor', 'service.online', 'service.captain', 'action.void'],
  Kitchen: ['service.kitchen'],
};

export function effectivePosPermissions(
  role: PosUserRole,
  permissions: readonly string[] | null,
  defaults: Record<PosUserRole, readonly string[]> = posRoleDefaults,
): string[] {
  if (role === 'Manager' || permissions === null) return [...(defaults[role] ?? [])];
  return [...permissions];
}

export function normalizePosPermissionsForSave(
  role: PosUserRole,
  selected: ReadonlySet<string>,
  groups: readonly PosPermissionGroup[] = posPermissionGroups,
  defaults: Record<PosUserRole, readonly string[]> = posRoleDefaults,
): string[] | null {
  if (role === 'Manager') return null;
  const ordered = groups.flatMap((g) => g.items.map((i) => i.key)).filter((k) => selected.has(k));
  const roleDefault = defaults[role] ?? [];
  if (ordered.length === roleDefault.length && ordered.every((k, idx) => k === roleDefault[idx])) {
    return null;
  }
  return ordered;
}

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

  hrEmployees(refresh = false): Observable<PosHrEmployeesResponse> {
    return this.http.get<PosHrEmployeesResponse>(refresh ? '/api/pos/users/hr-employees?refresh=true' : '/api/pos/users/hr-employees');
  }

  permissionSchema(): Observable<PosPermissionSchema> {
    return this.http.get<PosPermissionSchema>('/api/pos/users/permission-schema');
  }

  createUserFromHr(input: CreatePosUserFromHrInput): Observable<PosUser> {
    return this.http.post<PosUser>('/api/pos/users', input);
  }

  saveUser(id: string, input: PosUserInput): Observable<PosUser> {
    return this.http.put<PosUser>(`/api/pos/users/${id}`, input);
  }

  setUserPin(id: string, pin: string): Observable<PosUser> {
    return this.http.put<PosUser>(`/api/pos/users/${id}/pin`, { pin });
  }

  setUserPassword(id: string, email: string | null, password: string | null): Observable<PosUser> {
    return this.http.put<PosUser>(`/api/pos/users/${id}/password`, { email, password });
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

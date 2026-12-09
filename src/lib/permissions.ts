// Shared by server and UI. The UI uses these only to hide buttons —
// the server is the authority and never sends what a user may not see.
export type Perm =
  | 'jobs.view' | 'jobs.view_all' | 'jobs.view_department' | 'jobs.view_assigned' | 'jobs.create' | 'jobs.edit' | 'jobs.edit_assigned'
  | 'jobs.edit_completed' | 'jobs.delete' | 'jobs.cancel' | 'jobs.backdate'
  | 'jobs.assign_driver' | 'jobs.assign_vehicle' | 'jobs.override_conflicts' | 'jobs.update_status'
  | 'pod.upload' | 'pod.verify' | 'documents.upload' | 'documents.view_commercial'
  | 'finance.buying.view' | 'finance.buying.edit' | 'finance.selling.view'
  | 'finance.selling.edit' | 'finance.profit.view'
  | 'reports.view' | 'reports.export'
  | 'drivers.manage' | 'vehicles.manage' | 'customers.manage' | 'locations.manage'
  | 'users.manage' | 'roles.manage' | 'settings.manage' | 'audit.view'
  | 'users.manage_department' | 'roles.manage_department'
  | 'users.view_team' | 'users.manage_team' | 'jobfiles.view_team' | 'jobs.view_team' | 'runs.view_team' | 'pro.view_team'
  | 'runs.view_all' | 'runs.view_department' | 'runs.create' | 'runs.cancel' | 'runs.assign' | 'runs.update_status'
  | 'rentals.approve'
  | 'pro.view_all' | 'pro.view_department' | 'pro.create' | 'pro.assign' | 'pro.update' | 'pro.charges.view' | 'pro.charges.edit' | 'pro.configure'
  | 'jobfiles.view_all' | 'jobfiles.view_department' | 'jobfiles.create' | 'jobfiles.edit' | 'jobfiles.close'
  | 'quotes.view' | 'quotes.create' | 'quotes.approve'
  | 'warehouse.view' | 'warehouse.receive' | 'warehouse.move' | 'warehouse.dispatch' | 'warehouse.adjust' | 'warehouse.configure' | 'warehouse.orders.create'
  | 'documents.approve' | 'cases.view_all' | 'cases.manage' | 'cases.escalations' | 'vendors.manage' | 'vendors.requests' | 'erp.view' | 'erp.export'
  | 'commercial.manage' | 'jobfiles.view_assigned' | 'jobfiles.view_handed_over' | 'jobfiles.handover' | 'quotes.salesman_approve'
  | 'rates.agent_coordination' | 'customers.view_all' | 'rates.library'
  | 'lcl.view' | 'lcl.manage' | 'lcl.receive' | 'lcl.stuff'
  | 'templates.manage' | 'emails.view' | 'local_charges.manage'
  // migration 047: one action only; the "manage" right still means all of them (see canDo)
  | 'local_charges.view' | 'local_charges.create' | 'local_charges.edit'
  | 'vendors.view' | 'vendors.create' | 'vendors.edit' | 'vendors.delete'
  | 'customers.create' | 'customers.edit' | 'customers.delete'
  | 'templates.view' | 'templates.edit' | 'quotes.edit' | 'quotes.cancel'
  // migration 052 (1 Dec): extra shipment costs and the cost sheet for Accounts
  | 'costs.approve' | 'costs.accounts';

/** Migration 047: may this person do one action in a module? "x.manage" gives every action; "x.create" etc. just that one. */
export function canDo(has: (p: Perm) => boolean, manage: Perm, action: 'view' | 'create' | 'edit' | 'delete'): boolean {
  if (has(manage)) return true;
  if (!manage.endsWith('.manage')) return false;
  const one = (a: string) => has(manage.replace(/manage$/, a) as Perm);
  return one(action) || (action === 'view' && ['create', 'edit', 'delete'].some(one));   // whoever may change it may see it
}

export type Side = 'admin' | 'operations' | 'commercial' | 'documentation' | 'transport' | 'messenger' | 'finance' | 'pro' | 'warehouse';
/** 1 Dec: Commercials and Documentation are departments of their own. A shared Operations role may still be given there, and a
 *  Commercials role stays valid for anyone already in an Operations team — nobody's account stops working. */
export const sideFits = (roleSide: string | null | undefined, deptSide: string | null | undefined) => !roleSide || roleSide === deptSide
  || (roleSide === 'operations' && (deptSide === 'documentation' || deptSide === 'commercial')) || (roleSide === 'commercial' && deptSide === 'operations');
/** Sides that can never see selling price, revenue, profit or quotations (database rule user_has_perm). */
export const NO_SELLING_SIDES = ['transport', 'messenger', 'pro', 'warehouse'];

export interface FinancialAccess {
  buyingView: boolean; buyingEdit: boolean;
  sellingView: boolean; sellingEdit: boolean;
  profitView: boolean;
}

/** Derived rules close the inference gaps a flat permission list would leave open. */
export function financialAccess(has: (p: Perm) => boolean): FinancialAccess {
  const sellingView = has('finance.selling.view');
  const buyingView = has('finance.buying.view');
  return {
    buyingView,
    buyingEdit: buyingView && has('finance.buying.edit'),
    sellingView,
    sellingEdit: sellingView && has('finance.selling.edit'),
    // Profit = revenue − cost, so profit plus either side reveals the other.
    // Only someone who can already see both sides gets to see profit.
    profitView: sellingView && buyingView && has('finance.profit.view'),
  };
}

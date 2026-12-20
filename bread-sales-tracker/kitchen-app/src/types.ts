export type Lang = 'en' | 'hi';

/** What the kitchen can enter. Only the owner can change or delete an entry afterwards. */
export type Kind = 'produced' | 'assigned' | 'taken_back' | 'damaged' | 'repackaged';
export const KINDS: Kind[] = ['produced', 'assigned', 'taken_back', 'damaged', 'repackaged'];

export interface Chef {
  id: number;
  name: string;
  phone: string;
}

export interface Auth {
  token: string;
  chef: Chef;
}

export interface Product {
  id: number;
  name: string;
  localName: string | null;
  color: string;
  /** Only in day answers (turned-off breads still show while they have stock). */
  isActive?: boolean;
}

export interface DriverInfo {
  id: number;
  name: string;
  vehicleNumber: string | null;
}

export interface Setup {
  chef: Chef;
  businessName: string;
  products: Product[];
  drivers: DriverInfo[];
  timezone: string;
  today: string;
}

export interface KitchenLine {
  productId: number;
  opening: number;
  produced: number;
  takenBack: number;
  repackaged: number;
  damaged: number;
  assigned: number;
  adjusted: number;
  closing: number;
}

export interface DriverLine {
  productId: number;
  opening: number;
  given: number;
  sold: number;
  returned: number;
  takenBack: number;
  adjusted: number;
  closing: number;
}

export interface DriverStock {
  driverId: number;
  driverName: string;
  isActive: boolean;
  startDay: string;
  lines: DriverLine[];
}

export interface Entry {
  id: number;
  batchId: string;
  day: string;
  kind: Kind | 'adjust';
  productId: number;
  productName: string;
  driverId: number | null;
  driverName: string | null;
  quantity: number;
  originalQuantity: number | null;
  note: string | null;
  enteredAt: string;
  enteredBy: string | null;
  enteredByRole: 'chef' | 'owner';
  editedAt: string | null;
}

export interface DayData {
  day: string;
  today: string;
  products: Product[];
  kitchen: KitchenLine[];
  drivers: DriverStock[];
  entries: Entry[];
  fetchedAt: number;
}

/** An entry saved on the phone, waiting to be sent (or refused by the server). */
export interface PendingEntry {
  batchId: string;
  chefId: number;
  kind: Kind;
  driverId: number | null;
  items: Array<{ productId: number; quantity: number }>;
  note?: string;
  enteredAt: string;
  /** Business day on the phone when it was typed. */
  day: string;
  attempts: number;
  lastError?: string;
  rejected?: boolean;
}

export type Screen =
  | { name: 'home' }
  | { name: 'entry'; kind: Kind; driverId?: number }
  | { name: 'records'; date: string }
  | { name: 'drivers' };

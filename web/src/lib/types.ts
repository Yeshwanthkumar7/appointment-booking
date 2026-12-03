export type Role = 'OWNER' | 'CUSTOMER';
export type BookingStatus = 'confirmed' | 'cancelled' | 'completed';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface Service {
  id: string;
  businessId: string;
  name: string;
  durationMin: number;
  price: number;
  active: boolean;
}

export interface AvailabilityInterval {
  id?: string;
  weekday: number;
  startTime: string;
  endTime: string;
}

export interface Business {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  category: string | null;
  description: string | null;
  createdAt?: string;
  services?: Service[];
  availability?: AvailabilityInterval[];
}

export interface AvailableSlot {
  startsAt: string;
  endsAt: string;
  localDate: string;
  localStart: string;
  localEnd: string;
  timezone: string;
}

export interface Booking {
  id: string;
  businessId: string;
  serviceId: string;
  customerId: string;
  startsAt: string;
  endsAt: string;
  status: BookingStatus;
  reminderSentAt: string | null;
  createdAt: string;
  service: {
    id: string;
    name: string;
    durationMin: number;
    price: number;
    active: boolean;
  };
  business: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    category: string | null;
  };
  customer: {
    id: string;
    name: string;
    email: string;
  };
}

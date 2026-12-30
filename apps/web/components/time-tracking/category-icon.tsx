'use client';
import {
  Briefcase,
  ClipboardList,
  Coffee,
  Droplets,
  Hammer,
  Leaf,
  Package,
  Phone,
  Settings2,
  Sprout,
  Truck,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { CategoryIconKey } from '@/lib/time-category-icons';

const icons: Record<CategoryIconKey, LucideIcon> = {
  briefcase: Briefcase,
  wrench: Wrench,
  truck: Truck,
  package: Package,
  phone: Phone,
  clipboard: ClipboardList,
  leaf: Leaf,
  hammer: Hammer,
  coffee: Coffee,
  users: Users,
  droplets: Droplets,
  sprout: Sprout,
};

/** A custom activity's icon; activities without one keep the settings glyph. */
export function CategoryIcon({ icon, size = 17 }: { icon?: string | null; size?: number }) {
  const Icon = (icon && icons[icon as CategoryIconKey]) || Settings2;
  return <Icon size={size} aria-hidden="true" />;
}

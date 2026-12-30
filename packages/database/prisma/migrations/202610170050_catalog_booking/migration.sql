-- Online booking from the products and services list: a catalog item's online booking defaults. Whether it is
-- bookable, its service duration, and whether clients choose a quantity within a range. Booking forms copy them when
-- the item is added. Existing items are not bookable and have no duration.

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "allowQuantity" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "bookable" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "bookingMinutes" INTEGER,
ADD COLUMN     "maxQuantity" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "minQuantity" INTEGER NOT NULL DEFAULT 1;

-- Invariants Prisma cannot express, matching the booking form service rules: a duration in quarter
-- hours up to 12 hours, required for a bookable item; a quantity range of 1-99 when clients choose one, otherwise 1.
ALTER TABLE "Product" ADD CONSTRAINT "Product_booking_check" CHECK (
  ("bookingMinutes" IS NULL OR ("bookingMinutes" BETWEEN 15 AND 720 AND "bookingMinutes" % 15 = 0))
  AND (NOT "bookable" OR "bookingMinutes" IS NOT NULL)
  AND (("allowQuantity" AND "minQuantity" BETWEEN 1 AND 99 AND "maxQuantity" BETWEEN "minQuantity" AND 99)
    OR (NOT "allowQuantity" AND "minQuantity" = 1 AND "maxQuantity" = 1)));

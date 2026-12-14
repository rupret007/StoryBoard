-- A venue that says "try us again later" moves to nurture with a re-pitch date instead of being dropped.
ALTER TYPE "BookingStage" ADD VALUE IF NOT EXISTS 'nurture' AFTER 'conversation';

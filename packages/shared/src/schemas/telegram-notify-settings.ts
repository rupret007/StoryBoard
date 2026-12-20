import { z } from "zod";

export const telegramNotifyCategoriesSchema = z.object({
  approvals: z.boolean(),
  overdueTasks: z.boolean(),
  staleFollowUps: z.boolean(),
  showDay: z.boolean().optional()
});

export type TelegramNotifyCategories = {
  approvals: boolean;
  overdueTasks: boolean;
  staleFollowUps: boolean;
  showDay: boolean;
};

export const defaultTelegramNotifyCategories: TelegramNotifyCategories = {
  approvals: false,
  overdueTasks: false,
  staleFollowUps: false,
  showDay: true
};

export function mergeTelegramNotifyCategories(
  stored: unknown | null | undefined
): TelegramNotifyCategories {
  if (stored == null) {
    return { ...defaultTelegramNotifyCategories };
  }
  const parsed = telegramNotifyCategoriesSchema.safeParse(stored);
  if (!parsed.success) {
    return { ...defaultTelegramNotifyCategories };
  }
  return {
    ...defaultTelegramNotifyCategories,
    ...parsed.data,
    showDay: parsed.data.showDay ?? defaultTelegramNotifyCategories.showDay
  };
}

export const artistTelegramSettingsPatchSchema = z.object({
  telegramUrgentEnabled: z.boolean().optional(),
  telegramChatId: z.string().min(1).max(64).nullable().optional(),
  telegramNotifyCategories: telegramNotifyCategoriesSchema.partial().optional()
});

export type ArtistTelegramSettingsPatch = z.infer<
  typeof artistTelegramSettingsPatchSchema
>;

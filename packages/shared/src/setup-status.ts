export type SetupStepId =
  | "profile"
  | "members"
  | "press_kit"
  | "venues"
  | "templates"
  | "first_campaign"
  | "team";

export type SetupStatus = {
  artistId: string;
  completed: number;
  total: number;
  nextStepId: SetupStepId | null;
  steps: {
    id: SetupStepId;
    title: string;
    done: boolean;
    detail: string;
    href: string;
  }[];
};

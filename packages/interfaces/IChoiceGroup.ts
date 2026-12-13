import type { Types } from "mongoose";

/** One label inside a choice group. */
export interface IChoice {
  label: string;
}

/**
 * One choice selection recorded on an order line: the group the good offers
 * and the chosen label. Carries no price, cost, inventory, allergen, or
 * preparation-time effect.
 */
export interface IChoiceSelection {
  choiceGroupId: Types.ObjectId | string;
  choiceLabel: string;
}

/**
 * A venue-defined, reusable, single-select group of labels assigned to goods
 * (for example Doneness). A choice has no price, cost, inventory, allergen, or
 * preparation-time effect.
 */
export interface IChoiceGroup {
  _id?: Types.ObjectId | string;
  businessId: Types.ObjectId | string;
  name: string;
  required: boolean;
  choices: IChoice[];
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}

/** Client-facing projection of a choice group. */
export interface ChoiceGroupView {
  id: string;
  name: string;
  required: boolean;
  choices: IChoice[];
}

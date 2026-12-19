import mongoose, { Schema, model } from "mongoose";
import { paymentMethod } from "./paymentMethod.ts";
import { applyActiveOnlySoftDelete, softDeleteSchemaFields } from "./softDelete.ts";
import * as enums from "restaurant-pos-packages/enums";

const {
  allergensEnums,
  billingStatusEnums,
  goodsTaxCategoriesEnums,
  orderStatusEnums,
} = enums;

const orderSchema = new Schema(
  {
    // required fields
    dailyReferenceNumber: {
      type: Number,
      required: [true, "Daily reference number is required!"],
    }, // reference number for the day, every object create in the same day will have the same reference number
    billingStatus: {
      type: String,
      enum: [...billingStatusEnums],
      default: "Open",
    }, // payment state. Void and Invitation are manager changes; a cancel erases the order.
    orderStatus: {
      type: String,
      enum: [...orderStatusEnums],
      default: "Sent",
    }, // status regarding the order action to be taken or already taken
    orderGrossPrice: {
      type: Number,
      required: [true, "Order gross price is required!"],
    }, // final price of the sun of product being sold regardless of any discounts, voids, or cancellations
    orderNetPrice: {
      type: Number,
      required: [true, "Order net price is required!"],
    }, // amount after adjustments have been made to the final price, voids, invitations, discounts and promotions
    orderCostPrice: {
      type: Number,
      required: [true, "Order cost price is required!"],
    }, // cost price of the sun of product being sold regardless of any discounts, voids, or cancellations
    // user that created the order (employee or customer by createdAsRole)
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    },
    createdAsRole: {
      type: String,
      enum: ["employee", "customer"],
    },
    salesInstanceId: {
      type: Schema.Types.ObjectId,
      ref: "SalesInstance",
      required: [true, "Sales instance id is required!"],
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    }, // salesInstance refers to salesPoint, where the order was made
    businessGoodId: {
      type: Schema.Types.ObjectId,
      ref: "BusinessGood",
      required: [true, "Business good id is required!"],
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    }, // main product for this order line; one order = one billable line (one main product; quantity is multiple orders)
    addOns: {
      type: [Schema.Types.ObjectId],
      ref: "BusinessGood",
      default: undefined,
    }, // optional add-ons (e.g. burger + extra cheese); promotions apply only to businessGoodId, not to addOns
    components: {
      type: [
        {
          _id: false,
          businessGoodId: {
            type: Schema.Types.ObjectId,
            ref: "BusinessGood",
            required: [true, "Component business good id is required!"],
          },
          sellingPrice: {
            type: Number,
            required: [true, "Component selling price is required!"],
            min: [0, "Component selling price cannot be negative!"],
          }, // selling price at send; a later catalogue edit never alters it
          taxCategory: {
            type: String,
            enum: [...goodsTaxCategoriesEnums],
          }, // tax category at send; the rate still reads from the business tax configuration at settlement
        },
      ],
      default: undefined,
    }, // server-owned price components frozen at send (main good + one per add-on occurrence); absent on drafts and pre-component lines
    choiceSelections: {
      type: [
        {
          _id: false,
          choiceGroupId: {
            type: Schema.Types.ObjectId,
            ref: "ChoiceGroup",
            required: [true, "Choice group id is required!"],
          },
          choiceLabel: {
            type: String,
            required: [true, "Choice label is required!"],
          },
        },
      ],
      default: undefined,
    }, // structured choice selections (group + label); no price, cost, inventory, allergen, or preparation-time effect
    batchId: {
      type: Schema.Types.ObjectId,
      ref: "Batch",
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    }, // the send batch that committed this order; absent on a draft
    businessId: {
      type: Schema.Types.ObjectId,
      ref: "Business",
      required: [true, "Business id is required!"],
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    }, // business where the order was made

    // non required fields
    orderTaxAmount: {
      type: Number,
      min: [0, "Order tax amount cannot be negative!"],
    }, // tax drawn out of orderNetPrice, recorded as a snapshot at settlement; absent until settled, 0 on void/invitation lines
    orderTaxBreakdown: {
      type: [
        {
          _id: false,
          category: {
            type: String,
            enum: [...enums.taxCategoriesEnums],
            required: true,
          },
          ratePercent: { type: Number, required: true },
          taxableAmount: { type: Number, required: true },
          taxAmount: { type: Number, required: true },
        },
      ],
      default: undefined,
    }, // per-tax-category split stamped alongside orderTaxAmount at settlement
    orderTipTaxAmount: {
      type: Number,
      min: [0, "Order tip tax amount cannot be negative!"],
    }, // Tip-category tax drawn out of orderTips on the legacy close path; on the Payment path tip tax lives on the Payment
    orderTips: { type: Number }, // tips given or amount left by the client
    paymentMethod: {
      type: [paymentMethod],
      default: undefined,
    },
    allergens: { type: [String], enum: allergensEnums, default: undefined }, // this property is manualy added by the employee, the pos will filter all the business goods allergens that applyed and dont offer them to be purchased, this value will go to the kitcken
    promotionApplyed: { type: String }, // check if promotion is applyed by promotion date and time - done on the front end
    discountPercentage: { type: Number }, // percentage of a manual discount; applying one replaces any promotion on the order
    comments: { type: String }, // pure kitchen note only; never affects cost, inventory, allergens, or preparation time
    billingReasonCode: { type: String, select: false }, // operational-reason code for a void, invitation, or manual discount; staff-only, never on a guest projection
    billingReasonNote: { type: String, select: false }, // optional Other note paired with billingReasonCode; staff-only
    ...softDeleteSchemaFields,
  },
  {
    timestamps: true,
    trim: true,
  }
);

applyActiveOnlySoftDelete(orderSchema);

const Order = mongoose.models.Order || model("Order", orderSchema);
export default Order;

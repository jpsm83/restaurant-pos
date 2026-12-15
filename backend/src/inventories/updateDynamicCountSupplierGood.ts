import convert, { Unit } from "convert-units";
import { ClientSession, Types } from "mongoose";
import BusinessGood from "../models/businessGood.ts";
import Inventory from "../models/inventory.ts";
import SupplierGood from "../models/supplierGood.ts";

const updateDynamicCountSupplierGood = async (
  businessGoodsIds: Types.ObjectId[],
  addOrRemove: "add" | "remove",
  session: ClientSession
): Promise<true | string> => {
  try {
    const counts = new Map<string, number>();
    for (const id of businessGoodsIds) {
      const key = id.toString();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const uniqueIds = [...counts.keys()];
    // A sale or cancel still moves the stock a soft-deleted recipe already used.
    const businessGoodsIngredients = await BusinessGood.find({
      _id: { $in: businessGoodsIds },
    })
      .setOptions({ includeDeleted: true })
      .select(
        "ingredients.supplierGoodId ingredients.measurementUnit ingredients.requiredQuantity setMenuIds"
      )
      .populate({
        path: "setMenuIds",
        select:
          "ingredients.supplierGoodId ingredients.measurementUnit ingredients.requiredQuantity deleted",
        options: { includeDeleted: true },
        model: BusinessGood,
      })
      .session(session)
      .lean();

    if (
      !businessGoodsIngredients ||
      businessGoodsIngredients.length !== uniqueIds.length
    ) {
      return "Business goods not found!";
    }

    const allIngredientsRequired: {
      ingredientId: Types.ObjectId;
      requiredQuantity: number;
      measurementUnit: string;
    }[] = [];

    for (const businessGood of businessGoodsIngredients as Array<{
      _id: Types.ObjectId;
      ingredients?: Array<{
        supplierGoodId: Types.ObjectId;
        requiredQuantity: number;
        measurementUnit: string;
      }>;
      setMenuIds?: Array<{
        ingredients?: Array<{
          supplierGoodId: Types.ObjectId;
          requiredQuantity: number;
          measurementUnit: string;
        }>;
      } | null>;
    }>) {
      const times = counts.get(String(businessGood._id)) ?? 0;
      if (businessGood.ingredients) {
        for (const ing of businessGood.ingredients) {
          allIngredientsRequired.push({
            ingredientId: ing.supplierGoodId,
            requiredQuantity: ing.requiredQuantity * times,
            measurementUnit: ing.measurementUnit,
          });
        }
      }
      if (businessGood.setMenuIds) {
        for (const setMenuItem of businessGood.setMenuIds) {
          if (!setMenuItem?.ingredients) continue;
          for (const ing of setMenuItem.ingredients) {
            allIngredientsRequired.push({
              ingredientId: ing.supplierGoodId,
              requiredQuantity: ing.requiredQuantity * times,
              measurementUnit: ing.measurementUnit,
            });
          }
        }
      }
    }

    if (allIngredientsRequired.length === 0) {
      return true;
    }

    const inventoryItems = await Inventory.aggregate([
      {
        $match: {
          deleted: { $ne: true },
          setFinalCount: false,
          "inventoryGoods.supplierGoodId": {
            $in: allIngredientsRequired.map((ing) => ing.ingredientId),
          },
        },
      },
      {
        $project: {
          inventoryGoods: {
            $filter: {
              input: "$inventoryGoods",
              as: "item",
              cond: {
                $in: [
                  "$$item.supplierGoodId",
                  allIngredientsRequired.map((ing) => ing.ingredientId),
                ],
              },
            },
          },
        },
      },
      {
        $lookup: {
          from: "suppliergoods",
          localField: "inventoryGoods.supplierGoodId",
          foreignField: "_id",
          as: "supplierGoods",
        },
      },
      {
        $project: {
          "inventoryGoods.supplierGoodId": 1,
          "inventoryGoods.dynamicSystemCount": 1,
          "supplierGoods._id": 1,
          "supplierGoods.measurementUnit": 1,
        },
      },
    ]).session(session);

    if (!inventoryItems || inventoryItems.length === 0) {
      // The open inventory no longer holds a line for a soft-deleted supplier
      // good. Read that good, including its measurement unit, and let the sale
      // or cancellation finish without moving a deleted inventory.
      const retainedGoods = await SupplierGood.find({
        _id: {
          $in: allIngredientsRequired.map((ingredient) => ingredient.ingredientId),
        },
      })
        .setOptions({ includeDeleted: true })
        .select("measurementUnit deleted")
        .session(session)
        .lean();
      const retainedById = new Map(
        retainedGoods.map((good) => [String(good._id), good]),
      );
      const everyLineNamesADeletedGood = allIngredientsRequired.every(
        (ingredient) => {
          const good = retainedById.get(String(ingredient.ingredientId));
          return (
            good?.deleted === true && typeof good.measurementUnit === "string"
          );
        },
      );
      if (everyLineNamesADeletedGood) return true;
      return "Inventory not found!";
    }

    const supplierGoodUnitsMap = (inventoryItems[0].supplierGoods as Array<{
      _id: Types.ObjectId;
      measurementUnit: string;
    }>).reduce<Record<string, string>>((map, good) => {
      map[good._id.toString()] = good.measurementUnit;
      return map;
    }, {});

    const inventoryMap = (inventoryItems[0].inventoryGoods as Array<{
      supplierGoodId: Types.ObjectId;
      dynamicSystemCount: number;
    }>).reduce<Record<string, { supplierGoodId: Types.ObjectId; dynamicSystemCount: number }>>(
      (map, invItem) => {
        map[invItem.supplierGoodId.toString()] = invItem;
        return map;
      },
      {}
    );

    const bulkOperations = allIngredientsRequired
      .map((ingredientObj) => {
        const inventoryItem = inventoryMap[ingredientObj.ingredientId.toString()];
        const supplierGoodUnit = supplierGoodUnitsMap[ingredientObj.ingredientId.toString()];

        if (!inventoryItem || !supplierGoodUnit) return null;

        let quantityChange = ingredientObj.requiredQuantity;
        if (ingredientObj.measurementUnit !== supplierGoodUnit) {
          quantityChange = convert(quantityChange)
            .from(ingredientObj.measurementUnit as Unit)
            .to(supplierGoodUnit as Unit);
        }

        return {
          updateOne: {
            filter: {
              deleted: { $ne: true },
              setFinalCount: false,
              "inventoryGoods.supplierGoodId": ingredientObj.ingredientId,
            },
            update: {
              $inc: {
                "inventoryGoods.$.dynamicSystemCount":
                  addOrRemove === "add" ? quantityChange : -quantityChange,
              },
            },
          },
        };
      })
      .filter(Boolean) as Array<{
      updateOne: {
        filter: Record<string, unknown>;
        update: Record<string, unknown>;
      };
    }>;

    if (bulkOperations.length === 0) return "No bulk operations failed!";

    await Inventory.bulkWrite(bulkOperations, { session });

    return true;
  } catch (error) {
    return "Could not update dynamic count supplier good! " + error;
  }
}

export default updateDynamicCountSupplierGood;
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { ShieldAlert, UtensilsCrossed } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useErrorMessage, type ErrorFailure } from "@/i18n/errorCopy";
import { useChoiceGroupsQuery } from "@/services/goods/choiceGroupsService";
import {
  canAdministerVenue,
  canManageVenue,
  useBusinessAccessSnapshotQuery,
} from "@/services/employees/employeesService";
import { ServiceRequestError } from "@/services/serviceErrors";
import {
  useCreateSubcategoryMutation,
  useSubcategoryTreeQuery,
} from "@/services/subcategories/subcategoriesService";

import { ChoiceGroupsSection } from "./menu/ChoiceGroupsSection";
import { GoodsSection, canMarkClearManualUnavailability } from "./menu/GoodsSection";
import { AddNodeForm, SubcategoryNodeRow } from "./menu/SubcategoryTree";

function isForbiddenFailure(failure: ErrorFailure | null): boolean {
  return failure?.status === 403 || failure?.code.endsWith(".forbidden") === true;
}

/**
 * Venue Menu page (`/business/:businessId/menu`).
 *
 * The access snapshot gates the page; managers author the subcategory tree,
 * choice groups, and simple business goods.
 */
export default function BusinessMenuPage() {
  const { t } = useTranslation("business");
  const { businessId } = useParams<{ businessId: string }>();
  const resolveError = useErrorMessage();
  const accessQuery = useBusinessAccessSnapshotQuery(businessId);
  const access = accessQuery.data;
  const canManage =
    canManageVenue(access) || canAdministerVenue(access);
  const canMarkClear = canMarkClearManualUnavailability(access);
  const treeQuery = useSubcategoryTreeQuery(businessId, { enabled: canManage });
  const choiceGroupsQuery = useChoiceGroupsQuery(businessId, {
    enabled: canManage,
  });
  const createMutation = useCreateSubcategoryMutation(businessId ?? "");
  const choiceGroups = choiceGroupsQuery.data ?? [];

  const accessFailure =
    accessQuery.error instanceof ServiceRequestError
      ? accessQuery.error
      : null;
  const treeFailure =
    treeQuery.error instanceof ServiceRequestError ? treeQuery.error : null;

  if (accessQuery.isLoading) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6" aria-busy="true">
        <span className="sr-only">{t("menu.states.loading")}</span>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-24 w-full max-w-4xl" />
        <Skeleton className="h-40 w-full max-w-4xl" />
      </main>
    );
  }

  if (isForbiddenFailure(accessFailure) || (access && !canManage)) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-foreground">
          {t("menu.title")}
        </h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="size-4" aria-hidden />
              {t("menu.states.accessDeniedTitle")}
            </CardTitle>
            <CardDescription>
              {t("menu.states.accessDeniedDescription")}
            </CardDescription>
          </CardHeader>
        </Card>
      </main>
    );
  }

  if (treeQuery.isLoading) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6" aria-busy="true">
        <span className="sr-only">{t("menu.states.loading")}</span>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-40 w-full max-w-4xl" />
      </main>
    );
  }

  if (treeFailure) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-foreground">
          {t("menu.title")}
        </h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle>{t("menu.states.errorTitle")}</CardTitle>
            <CardDescription>{t("menu.states.errorDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Alert>{resolveError(treeFailure)}</Alert>
            <Button type="button" onClick={() => void treeQuery.refetch()}>
              {t("menu.states.retry")}
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  const categories = treeQuery.data?.categories ?? [];

  return (
    <main className="min-h-0 flex-1 space-y-6 p-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground">
          {t("menu.title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("menu.description")}</p>
      </div>

      {categories.map((category) => (
        <Card key={category.mainCategory} className="w-full max-w-4xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <UtensilsCrossed className="size-4" aria-hidden />
              {category.mainCategory}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {businessId ? (
              <AddNodeForm
                mainCategory={category.mainCategory}
                isPending={createMutation.isPending}
                onSubmit={(label) =>
                  createMutation.mutate({
                    label,
                    mainCategory: category.mainCategory,
                  })
                }
              />
            ) : null}
            {createMutation.error instanceof ServiceRequestError ? (
              <Alert>{resolveError(createMutation.error)}</Alert>
            ) : null}
            <ul className="space-y-3">
              {category.nodes.map((node) => (
                <SubcategoryNodeRow
                  key={node.id}
                  node={node}
                  businessId={businessId ?? ""}
                />
              ))}
            </ul>
          </CardContent>
        </Card>
      ))}

      {businessId ? <ChoiceGroupsSection businessId={businessId} /> : null}

      <Card className="w-full max-w-4xl">
        <CardHeader>
          <CardTitle className="text-base">{t("menu.goods.title")}</CardTitle>
          <CardDescription>{t("menu.goods.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {businessId ? (
            <GoodsSection
              businessId={businessId}
              choiceGroups={choiceGroups}
              tree={treeQuery.data}
              canMarkClear={canMarkClear}
            />
          ) : null}
        </CardContent>
      </Card>
    </main>
  );
}

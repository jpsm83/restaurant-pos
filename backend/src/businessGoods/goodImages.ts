/**
 * Business-good image set: up to three Cloudinary-backed photos with stable
 * ids. The client keeps by id and uploads new files; it never posts stored
 * URLs as the source of truth.
 */
import { Types } from "mongoose";
import type { BusinessGoodImageView } from "restaurant-pos-packages/interfaces/IBusinessGood";

import { badRequest } from "../errors/appError.ts";
import uploadFilesCloudinary from "../cloudinary/uploadFilesCloudinary.ts";
import deleteFilesCloudinary from "../cloudinary/deleteFilesCloudinary.ts";
import { isCloudinaryAssetUrl } from "../cloudinary/cloudinaryAsset.ts";
import type { MultipartFile } from "../schemas/multipart.ts";

export const MAX_BUSINESS_GOOD_IMAGES = 3;
/** Multipart field name for new image files. */
export const BUSINESS_GOOD_IMAGE_FIELD = "images";

export type StoredGoodImage = {
  _id: Types.ObjectId;
  url: string;
};

export function toImageViews(
  images: StoredGoodImage[] | undefined,
): BusinessGoodImageView[] {
  return (images ?? []).map((image) => ({
    id: String(image._id),
    url: image.url,
  }));
}

/** Convert legacy `imagesUrl` strings into id+url subdocuments. */
export function imagesFromLegacyUrls(
  urls: string[] | undefined,
): StoredGoodImage[] | undefined {
  if (!urls?.length) return undefined;
  return urls.map((url) => ({ _id: new Types.ObjectId(), url }));
}

function imageFilesOnly(files: MultipartFile[]): MultipartFile[] {
  return files.filter((file) => file.fieldname === BUSINESS_GOOD_IMAGE_FIELD);
}

async function uploadNewImages(params: {
  businessId: string;
  businessGoodId?: string;
  files: MultipartFile[];
}): Promise<StoredGoodImage[]> {
  if (params.files.length === 0) return [];

  const folder = params.businessGoodId
    ? `/business/${params.businessId}/goods/${params.businessGoodId}`
    : `/business/${params.businessId}/goods`;

  const response = await uploadFilesCloudinary({
    folder,
    filesArr: params.files.map((file) => ({
      buffer: file.buffer,
      mimeType: file.mimetype,
    })),
    onlyImages: true,
  });

  if (
    typeof response === "string" ||
    response.length === 0 ||
    !response.every((str) => str.includes("https://"))
  ) {
    throw badRequest(`Error uploading image: ${response}`);
  }

  return response.map((url) => ({ _id: new Types.ObjectId(), url }));
}

async function deleteOwnedUrls(urls: string[]): Promise<void> {
  for (const url of urls) {
    if (!isCloudinaryAssetUrl(url)) continue;
    const result = await deleteFilesCloudinary(url);
    if (result !== true) {
      throw badRequest(String(result));
    }
  }
}

/**
 * Build the stored image list for create from uploaded files. Zero files is
 * fine; more than three is refused.
 */
export async function resolveCreateImages(params: {
  businessId: string;
  files: MultipartFile[];
}): Promise<StoredGoodImage[] | undefined> {
  const files = imageFilesOnly(params.files);
  if (files.length > MAX_BUSINESS_GOOD_IMAGES) {
    throw badRequest(`A business good may have at most ${MAX_BUSINESS_GOOD_IMAGES} images.`, [
      {
        path: BUSINESS_GOOD_IMAGE_FIELD,
        message: `A business good may have at most ${MAX_BUSINESS_GOOD_IMAGES} images.`,
      },
    ]);
  }
  if (files.length === 0) return undefined;

  const uploaded = await uploadNewImages({
    businessId: params.businessId,
    files,
  });
  return uploaded;
}

/**
 * Replace the image set when `imageIds` was submitted (keep order + new files).
 * Omitting `imageIds` leaves the stored set alone. Unknown keep ids are refused.
 */
export async function resolveEditImages(params: {
  businessId: string;
  businessGoodId: string;
  stored: StoredGoodImage[] | undefined;
  imageIds: string[] | undefined;
  imageIdsSubmitted: boolean;
  files: MultipartFile[];
}): Promise<StoredGoodImage[] | undefined> {
  const files = imageFilesOnly(params.files);

  if (!params.imageIdsSubmitted) {
    if (files.length > 0) {
      throw badRequest("imageIds is required when uploading images.", [
        { path: "imageIds", message: "imageIds is required when uploading images." },
      ]);
    }
    return undefined;
  }

  const keepIds = params.imageIds ?? [];
  const byId = new Map(
    (params.stored ?? []).map((image) => [String(image._id), image]),
  );
  const kept: StoredGoodImage[] = [];
  for (const id of keepIds) {
    const image = byId.get(id);
    if (!image) {
      throw badRequest("Unknown image id.", [
        { path: "imageIds", message: "Unknown image id." },
      ]);
    }
    kept.push(image);
  }

  if (kept.length + files.length > MAX_BUSINESS_GOOD_IMAGES) {
    throw badRequest(`A business good may have at most ${MAX_BUSINESS_GOOD_IMAGES} images.`, [
      {
        path: BUSINESS_GOOD_IMAGE_FIELD,
        message: `A business good may have at most ${MAX_BUSINESS_GOOD_IMAGES} images.`,
      },
    ]);
  }

  const uploaded = await uploadNewImages({
    businessId: params.businessId,
    businessGoodId: params.businessGoodId,
    files,
  });

  const next = [...kept, ...uploaded];
  const nextIds = new Set(next.map((image) => String(image._id)));
  const removedUrls = (params.stored ?? [])
    .filter((image) => !nextIds.has(String(image._id)))
    .map((image) => image.url);

  await deleteOwnedUrls(removedUrls);
  return next;
}

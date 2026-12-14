const mongoose = require("mongoose");

const weblinkSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: () => new mongoose.Types.ObjectId().toString(),
    },
    mainFolderId: {
      type: String,
      trim: true,
      index: true,
      default: "",
    },
    driveFileId: {
      type: String,
      index: true,
    },
    orderId: {
      type: String, // changed from ObjectId
      ref: "order",
      required: true,
      index: true,
    },

    fileId: {
      type: String,
      unique: true,
    },
    status: {
      type: String,
      enum: ["uploading", "done", "failed"],
      default: "uploading",
    },
    retryCount: {
      type: Number,
      default: 0,
    },

    orderById: {
      type: String,
      trim: true,
      index: true,
    },

    orderByName: {
      type: String,
      trim: true,
    },
    type: {
      type: String,
      enum: ["image", "video"],
      default: "",
      index: true,
    },

    originalUrl: {
      type: String,
      trim: true,
    },

    originalKey: {
      type: String,
      default: "",
    },

    thumbnailImageUrl: {
      type: String,
      trim: true,
    },

    thumbnailKey: {
      type: String,
      trim: true,
    },

    mediumThumbnailUrl: {
      type: String,
      default: "",
    },

    mediumThumbnailKey: {
      type: String,
      default: "",
    },

    // Custom square thumbnail sizes (300 to 600)
    image300Url: { type: String, trim: true, default: "" },
    image300Key: { type: String, trim: true, default: "" },

    image350Url: { type: String, trim: true, default: "" },
    image350Key: { type: String, trim: true, default: "" },

    image400Url: { type: String, trim: true, default: "" },
    image400Key: { type: String, trim: true, default: "" },

    image450Url: { type: String, trim: true, default: "" },
    image450Key: { type: String, trim: true, default: "" },

    image500Url: { type: String, trim: true, default: "" },
    image500Key: { type: String, trim: true, default: "" },

    image550Url: { type: String, trim: true, default: "" },
    image550Key: { type: String, trim: true, default: "" },

    image600Url: { type: String, trim: true, default: "" },
    image600Key: { type: String, trim: true, default: "" },

    videoClipUrl: {
      type: String,
      trim: true,
    },

    videoClipKey: {
      type: String,
      trim: true,
    },

    inclusionType: {
      type: String,
      default: "",
    },
    duration: {
      type: String,
      default: "",
    },

    folderIds: {
      type: [String],
      default: [],
      index: true,
    },
    likedBy: {
      type: [String],
      default: [],
      index: true,
    },
    downloadCount: { type: Number, default: 0 },
    shareCount: { type: Number, default: 0 },
    statusReason: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

weblinkSchema.index(
  { driveFileId: 1, orderId: 1 },
  { unique: true }
);

module.exports = mongoose.model("weblinks", weblinkSchema);
const mongoose = require("mongoose");

const FolderSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: () => new mongoose.Types.ObjectId().toString(),
    },
    folderName: {
      type: String,
      required: true,
      trim: true,
    },
    isNewOneLink: {
      type: Boolean,
      default: false,
    },
    viewedBy: {
      type: [String], // userIds
      default: [],
      index: true
    },
    clickCount: {
      type: Number,
      default: 0
    },
    customerId: {
      type: String,
      required: true,
      index: true,
    },
    vendorId: {
      type: String,
      index: true,
    },
    eventId: {
      type: String,
      ref: "eventInvites",
      index: true,
    },
    orderId: {
      type: String,
      ref: "orders",
      index: true,
    },
    totalPersonCount: {
      type: Number,
      default: 0,
    }, 
    deviceTracking: [
      {
        userId: {
          type: String,
          index: true,
        },
        deviceType: {
          type: String,
          enum: ["ios", "android"],
        },
        trackedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],

    appUploadInclusions: [
      {
        inclusionType: {
          type: String,
          required: true,
        },
        value: {
          type: Boolean,
          default: false,
        },
        startedAt: {
          type: Date,
          default: Date.now,
        },
        updatedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    
    status: {
      type: String,
      enum: ["processing", "done", "failed"],
      default: "processing"
    },

    statusReason: {
      type: String,
      default: null
    },

    subFolders: [
      {
        _id: {
          type: String,
          default: () => new mongoose.Types.ObjectId().toString(),
        },
        folderName: {
          type: String,
          required: true,
          trim: true,
        },
        type: {
          type: String,
          enum: ["my_photos", "others"],
          required: true,
        },
        userId: {
          type: String,
          required: true,
          index: true,
        },
        personCount: {
          type: Number,
          default: 0,
        },

        isPersonFolder: {
          type: Boolean,
          default: false,
        },
        folderDp: {
          fileUrl: { type: String },
          thumbnailUrl: { type: String },
          s3Key: { type: String },
          thumbnailKey: { type: String }
        },
        isFromSupplierDone: {
          type: Boolean,
          default: false,
        },

        createdAt: {
          type: Date,
          default: Date.now,
        },
        isLocker: {
    type: Boolean,
    default: false,
    },
      },
    ],



    rawVideoClips: [
      {
        fileUrl: {
          type: String,
          required: true,
        },
        s3Key: {
          type: String,
          required: true,
        },
        fileName: String,
        fileType: String,
        submittedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],


  },
  { timestamps: true }
);


module.exports = mongoose.model("Folder", FolderSchema);

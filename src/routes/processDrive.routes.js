const express = require("express");
const router = express.Router();
const { handleDriveFolderUpload, uploadSingleImage, processSupplierS3Folder, processSupplierOrderS3Folder } = require("../services/drive.service");
const Folder = require("../models/folder");
const Order = require("../models/order");
const User = require("../models/user");
const EventinvitesModel = require("../models/event-invite");
const fs = require("fs");
const { sendWhatsApp } = require("../utils/whatsappservice");
const { uploadFileToS3, generateThumbnail, upload, generateVideoPreview, getVideoDuration, resizeImage, generateThumbnailVenue } = require("../utils/auth.util");
const sharp = require("sharp");
const fsPromise = require("fs").promises;
const { initiateMultipartUpload, completeMultipartUpload } = require('./videoUpload');
const multer = require("multer");
const path = require("path");
const WebLink = require("../models/weblink-images")
const Weblink = require("../models/weblink-images")
const fsPromises = require("fs").promises;
const AWS = require("aws-sdk");
const os = require("os");
const pLimit = require("p-limit");
const {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand
} = require("@aws-sdk/client-s3");
const driveQueue = pLimit(1);



const s3 = new AWS.S3({
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  region: process.env.AWS_REGION,
});
const uploadSingel = multer({ dest: "tempUploads/" });

const TEMP_DIR = path.join(process.cwd(), "tempUploads");
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });



router.get("/health", (req, res) => {
  res.json({ status: "OK" });
});

/**
 * DELETE /delete-image/:id
 * Deletes image by WebLink ID from MongoDB and S3
 */
router.delete("/delete-image/:id", async (req, res) => {
  const { id } = req.params;

  try {
    // Find the image in MongoDB
    const image = await WebLink.findById(id);
    if (!image) {
      return res.status(404).json({ message: "Image not found" });
    }

    // Build list of S3 keys to delete
    const keysToDelete = [];

    if (image.originalKey) keysToDelete.push({ Key: image.originalKey });
    if (image.thumbnailKey) keysToDelete.push({ Key: image.thumbnailKey });
    if (image.videoClipKey) keysToDelete.push({ Key: image.videoClipKey });

    if (keysToDelete.length > 0) {
      await s3
        .deleteObjects({
          Bucket: process.env.S3_BUCKET_NAME,
          Delete: { Objects: keysToDelete },
        })
        .promise();
    }

    // Delete document from MongoDB
    await WebLink.findByIdAndDelete(id);

    res.json({ message: "Image deleted successfully" });
  } catch (err) {
    console.error("Delete failed:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

router.post("/process-drive", async (req, res) => {
  const { folderUrl, order_id, phoneNo, customerId, mainFolderId } = req.body;
  if (!folderUrl || !order_id) {
    return res.status(400).json({ message: "folderUrl & order_id required" });
  }

  // Frontend ko turant response + queue position bata dein
  res.json({
    message: "Processing queued",
    positionInQueue: driveQueue.pendingCount + 1
  });

  // Queue ke andar daalein taaki ek waqt par sirf 1 folder process ho
  driveQueue(async () => {
    try {
      const vendorId = Number(order_id) + 10800;
      console.log(`🚀 Starting Drive job for vendorId: ${vendorId} | Remaining in queue: ${driveQueue.pendingCount}`);
      await handleDriveFolderUpload(folderUrl, vendorId, phoneNo, customerId, order_id, mainFolderId);
      console.log("✅ Drive processing completed:", vendorId);
    } catch (err) {
      console.error("❌ Drive processing failed:", err.message);
      await Folder.updateOne(
        { _id: mainFolderId },
        {
          $set: {
            status: "failed",
            statusReason: err.message || "Unknown processing error"
          }
        }
      );

      console.log("Folder status set to failed:", mainFolderId);
    }
  });
});


router.post("/create-subfolder", uploadSingel.single("file"), async (req, res) => {
  try {
    const {
      folderName,
      type,
      userId,
      subFolderName,
      customerId,
      vendorId,
      phoneNo,
      isLocker = false,
    } = req.body;

    if (!folderName || !type || !userId) {
      return res.status(400).json({
        message: "folderName, type and userId are required",
      });
    }

    const folder = await Folder.findOne({ folderName });

    if (!folder) {
      return res.status(404).json({
        message: "Main folder does not exist",
      });
    }

    if (type === "my_photos") {
      const alreadyExists = folder.subFolders.some(
        (sf) => sf.userId === userId && sf.type === "my_photos"
      );

      if (alreadyExists) {
        return res.status(409).json({
          message: "My Photos subfolder already exists",
        });
      }
    }

    let folderDp = "";

    // REUSE upload-single logic
    if (req.file) {
      folderDp = await uploadSingleImage({
        file: req.file,
        folderName,
        customerId,
        vendorId,
        phoneNo,
      });
    }

    const newSubFolder = {
      folderName: type === "my_photos" ? "My Photos" : subFolderName,
      type,
      userId: type === "my_photos" ? userId : folder.customerId,
      folderDp,
      isLocker: isLocker === "true" || isLocker === true,
    };

    const updatedFolder = await Folder.findOneAndUpdate(
      { folderName: folderName },
      { $push: { subFolders: newSubFolder } },
      { new: true }
    );

    const savedSubFolder = updatedFolder.subFolders[updatedFolder.subFolders.length - 1];


    res.status(201).json({
      message: "Subfolder created successfully",
      subFolder: savedSubFolder,
    });
  } catch (error) {
    console.error("Create subfolder error:", error);
    res.status(500).json({
      message: "Server error",
      error: error.message,
    });
  }
}
);

router.post("/upload-multiple", upload.array("images"), async (req, res) => {
  try {
    const { orderId, customerId, phoneNo, name, folderName } = req.body;
    const files = req.files;

    if (!files || files.length === 0) {
      return res.status(400).json({ message: "No images uploaded" });
    }

    const folder = await Folder.findOne({ folderName }).lean();

    if (!folder) {
      return res.status(404).json({
        message: "Folder not found",
      });
    }

    let finalOrderId = orderId;
    if (!finalOrderId && folderName) {
      finalOrderId = folderName.split("_")[0];
    }

    if (!finalOrderId || !customerId) {
      return res
        .status(400)
        .json({ message: "orderId and customerId are required" });
    }

    const folderPath = folderName;

    const results = [];

    for (const file of files) {
      const isImage = file.mimetype.startsWith("image/");
      const isVideo = file.mimetype.startsWith("video/");

      const originalPath = file.path;
      let thumbPath;
      let clipPath;

      try {
        // ================= IMAGE =================
        if (isImage) {
          const thumbName = `thumb_${file.filename}.webp`;
          thumbPath = path.join(TEMP_DIR, thumbName);

          await generateThumbnail(originalPath, thumbPath);
          
          const durationVal = await getVideoDuration(originalPath);

          const originalRes = await uploadFileToS3(
            originalPath,
            file.filename,
            folderPath,
            phoneNo,
            file.mimetype
          );

          const thumbRes = await uploadFileToS3(
            thumbPath,
            thumbName,
            folderPath,
            phoneNo,
            "image/webp"
          );

          const saved = await WebLink.create({
            orderId: finalOrderId.toString(),
            orderById: customerId,
            mainFolderId: folder._id,
            orderByName: phoneNo || "",
            type: "image",
            originalUrl: originalRes.Location,
            originalKey: originalRes.Key,
            thumbnailImageUrl: thumbRes.Location,
            thumbnailKey: thumbRes.Key,
            duration: durationVal,
          });

          results.push({
            fileName: file.originalname,
            imageId: saved._id,
            imageUrl: originalRes.Location,
            thumbnailUrl: thumbRes.Location,
          });
        }

        // ================= VIDEO =================
        else if (isVideo) {
          const clipName = `clip_${file.filename}.mp4`;
          clipPath = path.join(TEMP_DIR, clipName);

          await generateVideoPreview(originalPath, clipPath, 3);

          const videoRes = await uploadFileToS3(
            originalPath,
            file.filename,
            folderPath,
            phoneNo,
            file.mimetype
          );

          const clipRes = await uploadFileToS3(
            clipPath,
            clipName,
            folderPath,
            phoneNo,
            "video/mp4"
          );

          const saved = await WebLink.create({
            orderId: finalOrderId.toString(),
            orderById: customerId,
            mainFolderId: folder._id,
            orderByName: phoneNo || "",
            type: "video",
            originalUrl: videoRes.Location,
            originalKey: videoRes.Key,
            thumbnailImageUrl: null,
            thumbnailKey: null,
            videoClipUrl: clipRes.Location,
            videoClipKey: clipRes.Key,
          });

          results.push({
            fileName: file.originalname,
            imageId: saved._id,
            videoUrl: videoRes.Location,
            clipUrl: clipRes.Location,
          });
        }
      } catch (err) {
        console.error(`Processing failed: ${file.originalname}`, err.message);
        results.push({
          fileName: file.originalname,
          error: err.message,
        });
      } finally {
        // 🔥 GUARANTEED CLEANUP
        const paths = [originalPath, thumbPath, clipPath];

        await Promise.all(
          paths.map(async (p) => {
            if (p && fs.existsSync(p)) {
              try {
                await fsPromises.unlink(p);
                console.log("Deleted:", p);
              } catch (err) {
                console.error("Delete failed:", p, err.message);
              }
            }
          })
        );
      }
    }


    return res.status(200).json({
      success: true,
      total: results.length,
      images: results,
    });
  } catch (err) {
    console.error("Bulk upload error:", err.message);
    return res.status(500).json({ message: err.message });
  }
});


//admin panel create folder
// router.post("/upload", upload.array("files"), async (req, res) => {
//   try {
//     const { folderName, customerId, vendorId, phoneNo, isWeblink=true, fileId } = req.body;

//     if (!fileId) {
//     return res.status(400).json({ message: "fileId is required" });
//     }

//     if (!folderName || !customerId) {
//       return res
//         .status(400)
//         .json({ message: "Folder Name and Customer ID are required." });
//     }

//     const folder = await Folder.findOne({ folderName }).lean();

//     if (!folder) {
//       return res.status(404).json({
//         message: "Folder not found",
//       });
//     }

//     const mainFolderId = folder._id;

//     if (!req.files || req.files.length === 0) {
//       return res.status(400).json({ message: "No files were uploaded." });
//     }

//     const folderPath =  isWeblink ?
//      folderName : vendorId  ? 
//      `${folderName}_${customerId}_${vendorId}` :
//      `${folderName}_${customerId}`; 

//     const uploadedFiles = [];

//     for (const file of req.files) {
//       const filePath = file.path;
//       const fileName = file.filename;

//       const isImage = file.mimetype.startsWith("image/");
//       const isVideo = file.mimetype.startsWith("video/");

//       let thumbPath;
//       let clipPath;

//       try {
//         // ================= IMAGE =================
//         if (isImage) {
//           const thumbName = `thumb_${fileName}.webp`;
//           thumbPath = path.join(TEMP_DIR, thumbName);

//           await generateThumbnail(filePath, thumbPath);

//           const originalRes = await uploadFileToS3(
//             filePath,
//             fileName,
//             folderPath,
//             phoneNo,
//             file.mimetype
//           );

//           const thumbRes = await uploadFileToS3(
//             thumbPath,
//             thumbName,
//             folderPath,
//             phoneNo,
//             "image/webp"
//           );

//           await WebLink.create({
//             orderId: vendorId ? vendorId.toString() : folderName,
//             orderById: customerId,
//             orderByName: phoneNo || "",
//             type: "image",
//             originalUrl: originalRes.Location,
//             originalKey: originalRes.Key,
//             thumbnailImageUrl: thumbRes.Location,
//             thumbnailKey: thumbRes.Key,
//             videoClipUrl: null,
//             videoClipKey: null,
//             mainFolderId,
//           });

//           uploadedFiles.push({
//             fileName: file.originalname,
//             imageUrl: originalRes.Location,
//             thumbnailUrl: thumbRes.Location,
//           });
//         }

//         // ================= VIDEO =================
//         else if (isVideo) {
//           const clipName = `clip_${fileName}.mp4`;
//           clipPath = path.join(TEMP_DIR, clipName);

//           await generateVideoPreview(filePath, clipPath, 3);

//           const videoRes = await uploadFileToS3(
//             filePath,
//             fileName,
//             folderPath,
//             phoneNo,
//             file.mimetype
//           );

//           const clipRes = await uploadFileToS3(
//             clipPath,
//             clipName,
//             folderPath,
//             phoneNo,
//             "video/mp4"
//           );

//           await WebLink.create({
//             orderId: vendorId ? vendorId.toString() : folderName,
//             orderById: customerId,
//             orderByName: phoneNo || "",
//             type: "video",
//             originalUrl: videoRes.Location,
//             originalKey: videoRes.Key,
//             thumbnailImageUrl: null,
//             thumbnailKey: null,
//             videoClipUrl: clipRes.Location,
//             videoClipKey: clipRes.Key,
//             mainFolderId,
//           });

//           uploadedFiles.push({
//             fileName: file.originalname,
//             videoUrl: videoRes.Location,
//             clipUrl: clipRes.Location,
//           });
//         }

//         else {
//           uploadedFiles.push({
//             fileName: file.originalname,
//             error: "Unsupported file type",
//           });
//         }

//       } catch (error) {
//         console.error(`Error processing ${fileName}:`, error.message);
//         uploadedFiles.push({
//           fileName: file.originalname,
//           error: error.message,
//         });
//       } finally {
        
//         const paths = [filePath, thumbPath, clipPath];

//         for (const p of paths) {
//           if (!p) continue;

//           try {
//             await fsPromises.unlink(p);
//             console.log("Deleted:", p);
//           } catch (err) {
//             if (err.code !== "ENOENT") {
//               console.error("Delete failed:", p, err.message);
//             }
//           }
//         }
//       }
//     }

//     return res.status(201).json({
//       message: "Files uploaded successfully.",
//       files: uploadedFiles,
//     });

//   } catch (error) {
//     console.error("Upload error:", error);
//     return res.status(500).json({
//       message: "Server error",
//       error: error.message,
//     });
//   }
// });

// router.post("/upload", upload.array("files"), async (req, res) => {
//   try {
//     const {
//       folderName,
//       customerId,
//       vendorId,
//       phoneNo,
//       isWeblink = true,
//       fileId,
//     } = req.body;

//     // if (!fileId) {
//     //   return res.status(400).json({ message: "fileId is required" });
//     // }

//     if (!folderName || !customerId) {
//       return res
//         .status(400)
//         .json({ message: "Folder Name and Customer ID are required." });
//     }

//     const folder = await Folder.findOne({ folderName }).lean();
//     if (!folder) {
//       return res.status(404).json({ message: "Folder not found" });
//     }

//     const mainFolderId = folder._id;

//     if (!req.files || req.files.length === 0) {
//       return res.status(400).json({ message: "No files were uploaded." });
//     }

//     const folderPath = isWeblink
//       ? folderName
//       : vendorId
//         ? `${folderName}_${customerId}_${vendorId}`
//         : `${folderName}_${customerId}`;

//     const uploadedFiles = [];

//     // ================= LOOP START =================
//     for (const file of req.files) {
//       // const uniqueFileId = `${fileId}_${file.filename}`; // ✅ UNIQUE ID PER FILE
//       const uniqueFileId = fileId;
//       const filePath = file.path;
//       const fileName = file.filename;
//       const isImage = file.mimetype.startsWith("image/");
//       const isVideo = file.mimetype.startsWith("video/");

//       let thumbPath;
//       let clipPath;
//       let finalUpdateData = {};

//       try {
//         // ================= CHECK EXISTING =================
//         let existing = await WebLink.findOne({ fileId: uniqueFileId });

//         if (existing) {
//           if (existing.status === "done") {
//             uploadedFiles.push(existing);
//             continue;
//           }

//           if (existing.status === "uploading") {
//             uploadedFiles.push(existing);
//             continue;
//           }

//           if (existing.status === "failed") {
//             await WebLink.updateOne(
//               { fileId: uniqueFileId },
//               {
//                 status: "uploading",
//                 $inc: { retryCount: 1 },
//               },
//             );
//           }
//         } else {
//           await WebLink.create({
//             fileId: uniqueFileId,
//             orderId: vendorId ? vendorId.toString() : folderName,
//             orderById: customerId,
//             orderByName: phoneNo || "",
//             status: "uploading",
//             mainFolderId,
//             type: isVideo ? "video" : "image",
//             originalUrl: "pending",
//             originalKey: `pending_${uniqueFileId}_${Date.now()}`,
//           });
//         }

//         // ================= IMAGE =================
//         if (isImage) {
//           const thumbName = `thumb_${fileName}.webp`;
//           thumbPath = path.join(TEMP_DIR, thumbName);

//           await generateThumbnail(filePath, thumbPath);

//           const originalRes = await uploadFileToS3(
//             filePath,
//             fileName,
//             folderPath,
//             phoneNo,
//             file.mimetype,
//           );

//           const thumbRes = await uploadFileToS3(
//             thumbPath,
//             thumbName,
//             folderPath,
//             phoneNo,
//             "image/webp",
//           );

//           finalUpdateData = {
//             type: "image",
//             originalUrl: originalRes.Location,
//             originalKey: originalRes.Key,
//             thumbnailImageUrl: thumbRes.Location,
//             thumbnailKey: thumbRes.Key,
//           };
//         }

//         // ================= VIDEO =================
//         else if (isVideo) {
//           const clipName = `clip_${fileName}.mp4`;
//           clipPath = path.join(TEMP_DIR, clipName);

//           await generateVideoPreview(filePath, clipPath, 3);

//           const videoRes = await uploadFileToS3(
//             filePath,
//             fileName,
//             folderPath,
//             phoneNo,
//             file.mimetype,
//           );

//           const clipRes = await uploadFileToS3(
//             clipPath,
//             clipName,
//             folderPath,
//             phoneNo,
//             "video/mp4",
//           );

//           finalUpdateData = {
//             type: "video",
//             originalUrl: videoRes.Location,
//             originalKey: videoRes.Key,
//             videoClipUrl: clipRes.Location,
//             videoClipKey: clipRes.Key,
//           };
//         } else {
//           throw new Error("Unsupported file type");
//         }

//         // ================= UPDATE DONE =================
//         const updatedDoc = await WebLink.findOneAndUpdate(
//           { fileId: uniqueFileId }, // ✅ FIXED
//           {
//             ...finalUpdateData,
//             status: "done",
//           },
//           { new: true },
//         );

//         uploadedFiles.push(updatedDoc);
//       } catch (error) {
//         console.error(`Error processing ${fileName}:`, error.message);

//         // ================= UPDATE FAILED =================
//         await WebLink.updateOne(
//           { fileId: uniqueFileId }, // ✅ FIXED
//           { status: "failed" },
//         );

//         uploadedFiles.push({
//           fileName: file.originalname,
//           error: error.message,
//         });
//       } finally {
//         // ================= CLEANUP =================
//         const paths = [filePath, thumbPath, clipPath];

//         for (const p of paths) {
//           if (p) {
//             try {
//               await fsPromises.unlink(p);
//             } catch (err) {}
//           }
//         }
//       }
//     }

//     return res.status(201).json({
//       message: "Processing complete",
//       files: uploadedFiles,
//     });
//   } catch (error) {
//     console.error("Upload error:", error);
//     return res.status(500).json({
//       message: "Server error",
//       error: error.message,
//     });
//   }
// });


router.post("/upload", upload.array("files"), async (req, res) => {
  try {
    const {
      folderName,
      customerId,
      vendorId,
      phoneNo,
      isWeblink = true,
      fileId,
      isLastFile,
    } = req.body;

    const shouldSendWhatsApp = isLastFile === "true";

    if (!fileId) {
      return res.status(400).json({
        message: "fileId is required",
      });
    }

    if (!folderName || !customerId) {
      return res.status(400).json({
        message: "Folder Name and Customer ID are required.",
      });
    }

    const folder = await Folder.findOne({ folderName }).lean();

    if (!folder) {
      return res.status(404).json({
        message: "Folder not found",
      });
    }

    const mainFolderId = folder._id;

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({
        message: "No files were uploaded.",
      });
    }

    const folderPath = isWeblink
      ? folderName
      : vendorId
        ? `${folderName}_${customerId}_${vendorId}`
        : `${folderName}_${customerId}`;

    const uploadedFiles = [];

    for (const file of req.files) {
      const filePath = file.path;
      const fileName = file.filename;

      const isImage = file.mimetype.startsWith("image/");
      const isVideo = file.mimetype.startsWith("video/");

      let thumbPath;
      let clipPath;
      let finalUpdateData = {};

      try {
        // ================= CHECK EXISTING =================

        let existing = await WebLink.findOne({ fileId });

        if (existing) {
          if (existing.status === "done") {
            return res.status(200).json({
              message: "Already uploaded",
              files: [existing],
            });
          }

          if (existing.status === "uploading") {
            return res.status(200).json({
              message: "Already uploading",
              files: [existing],
            });
          }

          if (existing.status === "failed") {
            await WebLink.updateOne(
              { fileId },
              {
                status: "uploading",
                $inc: { retryCount: 1 },
              },
            );
          }
        } else {
          // ================= CREATE LOCK DOC =================

          try {
            await WebLink.create({
              fileId,
              orderId: vendorId ? vendorId.toString() : folderName,
              orderById: customerId,
              orderByName: phoneNo || "",
              status: "uploading",
              mainFolderId,
              type: isVideo ? "video" : "image",

              originalUrl: "pending",
              originalKey: "pending",

              thumbnailImageUrl: "pending",
              thumbnailKey: "pending",

              videoClipUrl: "pending",
              videoClipKey: "pending",
            });
          } catch (err) {
            // ================= RACE CONDITION =================

            if (err.code === 11000) {
              const doc = await WebLink.findOne({ fileId });

              return res.status(200).json({
                message: "Already processing",
                files: [doc],
              });
            }

            throw err;
          }
        }

        // ================= IMAGE =================

        if (isImage) {
          const thumbName = `thumb_${fileName}.webp`;

          thumbPath = path.join(TEMP_DIR, thumbName);

          await generateThumbnail(filePath, thumbPath);

          const originalRes = await uploadFileToS3(
            filePath,
            fileName,
            folderPath,
            phoneNo,
            file.mimetype,
          );

          const thumbRes = await uploadFileToS3(
            thumbPath,
            thumbName,
            folderPath,
            phoneNo,
            "image/webp",
          );

          finalUpdateData = {
            type: "image",

            originalUrl: originalRes.Location,
            originalKey: originalRes.Key,

            thumbnailImageUrl: thumbRes.Location,
            thumbnailKey: thumbRes.Key,
          };
        }

        // ================= VIDEO =================
        else if (isVideo) {
          const clipName = `clip_${fileName}.mp4`;

          clipPath = path.join(TEMP_DIR, clipName);

          await generateVideoPreview(filePath, clipPath, 3);

          const durationVal = await getVideoDuration(filePath);

          const videoRes = await uploadFileToS3(
            filePath,
            fileName,
            folderPath,
            phoneNo,
            file.mimetype,
          );

          const clipRes = await uploadFileToS3(
            clipPath,
            clipName,
            folderPath,
            phoneNo,
            "video/mp4",
          );

          finalUpdateData = {
            type: "video",

            originalUrl: videoRes.Location,
            originalKey: videoRes.Key,

            videoClipUrl: clipRes.Location,
            videoClipKey: clipRes.Key,
            duration: durationVal,
          };
        } else {
          throw new Error("Unsupported file type");
        }

        // ================= UPDATE DONE =================

        const updatedDoc = await WebLink.findOneAndUpdate(
          { fileId },
          {
            ...finalUpdateData,
            status: "done",
          },
          { new: true },
        );

        if (
          shouldSendWhatsApp &&
          updatedDoc?.status === "done" &&
          isWeblink === "true"
        ) {
          try {


            // PASTE EVENT NAME CODE HERE
            let eventName = "";

            if (folder.eventId) {
              const eventDoc = await EventinvitesModel.findById(folder.eventId).lean();

              if (eventDoc?.hostName) {
                eventName = eventDoc.hostName;
              }
            }

            if (!eventName) {
              const order = await Order.findOne({
                order_id: folder.orderId,
              }).lean();

              if (order?.eventName) {
                eventName = order.eventName;
              }
            }

            if (!eventName || !eventName.trim()) {
              console.log("[WEBLINK WHATSAPP] Event name not found. Skipping WhatsApp.");
            }
            else {

            // Get host + guest IDs from folder
            const folderWithViewers = await Folder.findById(mainFolderId)
              .select("viewedBy")
              .lean();

            const viewerIds = (folderWithViewers?.viewedBy || [])
              .map((viewer) => viewer.userId)
              .filter(Boolean);

            // Get host and guest phone numbers
            const users = await User.find({
              _id: { $in: viewerIds },
            })
              .select("phone")
              .lean();

              // Get order phone number
              const order = await Order.findOne({
                order_id: folder.orderId,
              })
                .select("phone_no")
                .lean();

            const phoneNumbers = [
              phoneNo,
              order?.phone_no,
              ...users.map((user) => user.phone),
            ]
              .filter(Boolean)
              .map((phone) => String(phone).trim())
              .filter(Boolean);

              const uniquePhoneNumbers = [...new Set(phoneNumbers)];

            const results = await Promise.all(
              uniquePhoneNumbers.map((mobile) =>
                sendWhatsApp(
                  mobile,
                  "event_capsule_update",
                  eventName
                )
              )
            );

            console.log("[WEBLINK WHATSAPP] Results:", results);
          }
          } catch (whatsappError) {
            console.error(
              "[WEBLINK WHATSAPP] Error:",
              whatsappError.message
            );
          }
        }


        uploadedFiles.push(updatedDoc);
      } catch (error) {
        console.error(`Error processing ${fileName}:`, error);

        // ================= UPDATE FAILED =================

        await WebLink.findOneAndUpdate(
          { fileId },
          {
            status: "failed",
          },
        );

        uploadedFiles.push({
          fileName: file.originalname,
          error: error.message,
        });
      } finally {
        // ================= CLEANUP =================

        const paths = [filePath, thumbPath, clipPath];

        for (const p of paths) {
          if (!p) continue;

          try {
            await fsPromises.unlink(p);
          } catch {}
        }
      }
    }

    return res.status(201).json({
      message: "Processing complete",
      files: uploadedFiles,
    });
  } catch (error) {
    console.error("Upload error:", error);

    return res.status(500).json({
      message: "Server error",
      error: error.message,
    });
  }
});
router.put(
  "/update-subfolder-dp",
  uploadSingel.single("image"),
  async (req, res) => {
    const { folderId, subFolderId, phoneNo } = req.body;
    const file = req.file;

    if (!file) {
      return res.status(400).json({ message: "No image uploaded" });
    }

    try {
      const folder = await Folder.findById(folderId);
      if (!folder) {
        return res.status(404).json({ message: "Folder not found" });
      }

      const subFolder = folder.subFolders.id(subFolderId);
      if (!subFolder) {
        return res.status(404).json({ message: "Subfolder not found" });
      }

      // ================= DELETE OLD =================
      const keysToDelete = [];

      if (subFolder.folderDp?.s3Key) {
        keysToDelete.push({ Key: subFolder.folderDp.s3Key });
      }

      if (subFolder.folderDp?.thumbnailKey) {
        keysToDelete.push({ Key: subFolder.folderDp.thumbnailKey });
      }

      if (keysToDelete.length > 0) {
        await s3.deleteObjects({
          Bucket: process.env.S3_BUCKET_NAME,
          Delete: { Objects: keysToDelete },
        }).promise();
      }

      // ================= NEW UPLOAD =================
      const filePath = file.path;
      const fileName = file.filename;

      const thumbName = `thumb_${fileName}.webp`;
      const thumbPath = path.join(TEMP_DIR, thumbName);

      await generateThumbnail(filePath, thumbPath);

      // safer phone
      const safePhone =
        phoneNo && typeof phoneNo === "string"
          ? phoneNo.replace(/[^0-9]/g, "")
          : "unknown";

      const originalRes = await uploadFileToS3(
        filePath,
        fileName,
        "subfolder-dp",
        safePhone,
        file.mimetype
      );

      const thumbRes = await uploadFileToS3(
        thumbPath,
        thumbName,
        "subfolder-dp",
        safePhone,
        "image/webp"
      );

      // ================= SAVE IN DB =================
      subFolder.folderDp = {
        fileUrl: originalRes.Location,
        s3Key: originalRes.Key,

        thumbnailUrl: thumbRes.Location,
        thumbnailKey: thumbRes.Key,
      };

      await folder.save();

      // ================= CLEANUP =================
      [filePath, thumbPath].forEach((p) => {
        if (p && fs.existsSync(p)) {
          try {
            fs.unlinkSync(p);
          } catch (err) {
            console.error("Delete failed:", p);
          }
        }
      });

      // ================= RESPONSE =================
      res.json({
        message: "Subfolder DP updated successfully",
        data: subFolder.folderDp,
      });

    } catch (err) {
      console.error("Update failed:", err);
      res.status(500).json({
        message: "Server error",
        error: err.message,
      });
    }
  }
);

const s3Client = new S3Client({
  region: "eu-north-1",
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

const BUCKET_NAME = "photography-hora";

// Helper: Stream to Buffer
const streamToBuffer = async (stream) => {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (chunk) => chunks.push(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });
};

router.post("/resize-and-clean-original-images", async (req, res) => {
  const { mainFolderId } = req.body;

  if (!mainFolderId) {
    return res.status(400).json({
      success: false,
      message: "mainFolderId is required",
    });
  }

  try {
    const items = await Weblink.find({
      mainFolderId,
      type: "image",
    });

    if (!items.length) {
      return res.status(404).json({
        success: false,
        message: "No images found for this mainFolderId",
      });
    }
    res.status(200).json({
      success: true,
      message: "Image resize process started in background",
      mainFolderId,
      totalImages: items.length,
    });

    (async () => {
    let processedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
      try {
    for (const item of items) {
      let inputFilePath = null;
      let outputFilePath = null;

      try {
        const oldOriginalKey = item.originalKey;

        // Skip missing key or already converted images
        if (!oldOriginalKey || oldOriginalKey.includes("/2880_")) {
          skippedCount++;
          continue;
        }

        console.log(`Processing: ${oldOriginalKey}`);

 
        const getObjResponse = await s3Client.send(
          new GetObjectCommand({
            Bucket: BUCKET_NAME,
            Key: oldOriginalKey,
          })
        );

        const imageBuffer = await streamToBuffer(getObjResponse.Body);

        const tempId = item._id.toString();
        inputFilePath = path.join(os.tmpdir(), `input_${tempId}.jpg`);
        outputFilePath = path.join(os.tmpdir(), `output_${tempId}.jpg`);

        fs.writeFileSync(inputFilePath, imageBuffer);

       
        await resizeImage(inputFilePath, outputFilePath, 2880);

        
        const keyParts = oldOriginalKey.split("/");
        if (keyParts.length < 2) {
          failedCount++;
          continue;
        }

        const folderPrefix = keyParts.slice(0, -1).join("/");
        const fileNameWithExt = keyParts[keyParts.length - 1];
        const lastDotIndex = fileNameWithExt.lastIndexOf(".");

        if (lastDotIndex === -1) {
          failedCount++;
          continue;
        }

        const baseName = fileNameWithExt.substring(0, lastDotIndex);
        const newOriginalKey = `${folderPrefix}/2880_${baseName}.jpeg`;

        // 4. Resized image S3 for upload 
        const resizedImageBuffer = fs.readFileSync(outputFilePath);
        await s3Client.send(
          new PutObjectCommand({
            Bucket: BUCKET_NAME,
            Key: newOriginalKey,
            Body: resizedImageBuffer,
            ContentType: "image/jpeg",
          })
        );

        // 5. s3 delete original
        await s3Client.send(
          new DeleteObjectCommand({
            Bucket: BUCKET_NAME,
            Key: oldOriginalKey,
          })
        );

        // 6. DB fields update 
        const newOriginalUrl = `https://${BUCKET_NAME}.s3.eu-north-1.amazonaws.com/${newOriginalKey}`;

        item.originalKey = newOriginalKey;
        item.originalUrl = newOriginalUrl;
        await item.save();

        processedCount++;
        console.log(`Successfully updated item ${item._id} to 2880 version.`);
      } catch (singleFileError) {
        console.error(`Error processing file ${item._id}:`, singleFileError.message);
        failedCount++;
      } finally {
        // Disk memory cleanup
        if (inputFilePath && fs.existsSync(inputFilePath)) {
          fs.unlinkSync(inputFilePath);
        }
        if (outputFilePath && fs.existsSync(outputFilePath)) {
          fs.unlinkSync(outputFilePath);
        }
      }
    }
      } catch (error) {
        console.error("Background process error:", error);
      }
      console.log("Process completed", {
        totalFound: items.length,
        processedCount,
        failedCount,
        skippedCount,
      });
    })();

  } catch (error) {
    console.error("Bulk process error:", error);
    return res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});


const generateThumbnail306 = async (
  inputPath,
  outputPath,
  rotation = 0,
  width = 600,
  height = 600
) => {
  if (inputPath && fs.existsSync(inputPath)) {
    console.log(
      "inputPath =====",
      inputPath,
      "EXISTS OR NOT ",
      fs.existsSync(inputPath)
    );
  }

  try {
    let image = sharp(inputPath);

    if ([90, 180, 270].includes(rotation)) {
      console.log(
        `🔄 THUMBNAIL ROTATION APPLYING: ${rotation}°`
      );
      image = image.rotate(rotation);
    } else {
      image = image.rotate();
    }

    // const outputBuffer = await image
    //   .resize({
    //     width,
    //     height,
    //     fit: "cover",
    //     position: sharp.strategy.entropy,
    //     kernel: sharp.kernel.lanczos3,
    //     withoutEnlargement: false,
    //   })
    //   .sharpen(0.8)
    //   .webp({
    //     lossless: true,
    //     effort: 4,
    //   })
    //   .toBuffer();




    // const outputBuffer = await image
    //   .resize({
    //     width,
    //     height,
    //     fit: "contain",
    //     position: "centre",
    //     background: { r: 255, g: 255, b: 255, alpha: 1 },
    //     kernel: sharp.kernel.lanczos3,
    //     withoutEnlargement: false,
    //   })
    //   .sharpen(0.8)
    //   .webp({
    //     lossless: true,
    //     effort: 4,
    //   })
    //   .toBuffer();



    const outputBuffer = await image
      .resize({
        width,
        height,
        fit: "contain",
        position: "centre",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
        kernel: sharp.kernel.lanczos3,
        withoutEnlargement: false,
      })
      .sharpen(0.8)
      .webp({
        lossless: true,
        effort: 4,
      })
      .toBuffer();





    await fsPromise.writeFile(outputPath, outputBuffer);

    console.log(
      `Thumbnail (${width}x${height}) saved at: ${outputPath} (Size: ${(
        outputBuffer.length / 1024
      ).toFixed(2)} KB)`
    );

    return outputPath;
  } catch (error) {
    console.error(
      "Error generating thumbnail:",
      error
    );

    throw error;
  }
};




router.post("/generate-small-thumbnails-for-capsuleSlider", async (req, res) => {
  const { mainFolderIds } = req.body;

  if (
    !Array.isArray(mainFolderIds) ||
    !mainFolderIds.length ||
    mainFolderIds.length > 10
  ) {
    return res.status(400).json({
      success: false,
      message: "Please provide 1 to 10 mainFolderIds",
    });
  }

  const folderIds = [
    ...new Set(
      mainFolderIds
        .filter((id) => typeof id === "string")
        .map((id) => id.trim())
        .filter(Boolean)
    ),
  ];

  if (!folderIds.length) {
    return res.status(400).json({
      success: false,
      message: "Valid mainFolderIds are required",
    });
  }

  res.status(202).json({
    success: true,
    message: "Small thumbnail migration started",
    totalFolders: folderIds.length,
    mainFolderIds: folderIds,
  });

  // Background migration
  (async () => {
    let totalProcessed = 0;
    let totalFailed = 0;
    let totalSkipped = 0;

    for (const mainFolderId of folderIds) {
      console.log(`\nStarting folder: ${mainFolderId}`);

      let folderProcessed = 0;
      let folderFailed = 0;
      let folderSkipped = 0;

      try {
        const items = await Weblink.find({
          mainFolderId,
          type: "image",
          status: "done",
        }).select(
          "_id originalKey mediumThumbnailKey mediumThumbnailUrl thumbnailImageUrl"
        );

        console.log(
          `Found ${items.length} images in folder ${mainFolderId}`
        );


        const BATCH_SIZE = 5;

        for (let i = 0; i < items.length; i += BATCH_SIZE) {
          const batch = items.slice(i, i + BATCH_SIZE);

          console.log(
            `Starting batch ${Math.floor(i / BATCH_SIZE) + 1}, total images: ${batch.length}`
          );

          await Promise.all(
            batch.map(async (item) => {
              let inputFilePath = null;
              let outputFilePath = null;

              try {
                const originalKey = item.originalKey;

                // Original key missing
                if (!originalKey) {
                  folderSkipped++;
                  totalSkipped++;
                  return;
                }

                console.log(`Processing image: ${item._id}`);

                // 1. Download original image from S3
                const getResponse = await s3Client.send(
                  new GetObjectCommand({
                    Bucket: BUCKET_NAME,
                    Key: originalKey,
                  })
                );

                const imageBuffer = await streamToBuffer(
                  getResponse.Body
                );

                const tempId = item._id.toString();

                inputFilePath = path.join(
                  os.tmpdir(),
                  `small_input_${tempId}.webp`
                );

                outputFilePath = path.join(
                  os.tmpdir(),
                  `small_output_${tempId}.webp`
                );

                fs.writeFileSync(inputFilePath, imageBuffer);


                await generateThumbnailVenue(
                  inputFilePath,
                  outputFilePath,
                  0,
                  {
                    width: 600,
                    height: 600,
                    quality: 85,
                    fit: "cover",
                  }
                );

                // 2. Generate fresh 306x306 thumbnail
                // await generateThumbnail306(
                //   inputFilePath,
                //   outputFilePath,
                //   0
                // );

                // 3. Create new S3 key
                const keyParts = originalKey.split("/");
                const fileName = keyParts.pop();

                const folderPrefix = keyParts.join("/");
                const baseName = fileName.replace(/\.[^.]+$/, "");

                const newThumbnailKey =
                  `${folderPrefix}/600_testThirdOne/${baseName}.webp`;

                // 4. Upload new thumbnail to S3
                const thumbnailBuffer = fs.readFileSync(
                  outputFilePath
                );

                await s3Client.send(
                  new PutObjectCommand({
                    Bucket: BUCKET_NAME,
                    Key: newThumbnailKey,
                    Body: thumbnailBuffer,
                    ContentType: "image/webp",
                  })
                );

                // 5. Create new thumbnail URL
                const newThumbnailUrl =
                  `https://${BUCKET_NAME}.s3.eu-north-1.amazonaws.com/${newThumbnailKey
                    .split("/")
                    .map(encodeURIComponent)
                    .join("/")}`;

                // 6. Update MongoDB
                await Weblink.updateOne(
                  { _id: item._id },
                  {
                    $set: {
                      thumbnailImageUrl: newThumbnailUrl,
                    },
                  }
                );

                folderProcessed++;
                totalProcessed++;

                console.log(
                  `306x306 thumbnail generated successfully: ${item._id}`
                );

              } catch (singleFileError) {
                console.error(
                  `Image failed ${item._id}:`,
                  singleFileError.message
                );

                folderFailed++;
                totalFailed++;

              } finally {
                // Delete local temporary files only
                if (
                  inputFilePath &&
                  fs.existsSync(inputFilePath)
                ) {
                  fs.unlinkSync(inputFilePath);
                }

                if (
                  outputFilePath &&
                  fs.existsSync(outputFilePath)
                ) {
                  fs.unlinkSync(outputFilePath);
                }
              }
            })
          );

          console.log(
            `Batch completed: ${Math.floor(i / BATCH_SIZE) + 1}`,
            {
              totalProcessed,
              totalFailed,
              totalSkipped,
            }
          );
        }


      } catch (folderError) {
        console.error(
          `Folder failed ${mainFolderId}:`,
          folderError.message
        );
      }

      console.log(`Folder completed: ${mainFolderId}`, {
        folderProcessed,
        folderFailed,
        folderSkipped,
      });
    }

    console.log("ALL THUMBNAIL MIGRATION COMPLETED", {
      totalFolders: folderIds.length,
      totalProcessed,
      totalFailed,
      totalSkipped,
    });

  })().catch((error) => {
    console.error("Migration background error:", error);
  });
});



router.post('/initiate', initiateMultipartUpload);
router.post('/complete', completeMultipartUpload);


router.post("/get-event-capsule-presigned-url", async (req, res) => {
  try {
    const { fileName, fileType, folderName, inclusionType } = req.body;

    if (!fileName || !fileType || !folderName || !inclusionType) {
      return res.status(400).json({
        success: false,
        message: "fileName, fileType and folderName are required",
      });
    }

    const key = `${folderName}/${fileName}`;

    const uploadURL = await s3.getSignedUrlPromise("putObject", {
      Bucket: process.env.S3_BUCKET_NAME,
      Key: key,
      ContentType: fileType,
      Metadata: {
        inclusiontype: inclusionType,
      },
      Expires: 900, // 15 minutes
    });

    return res.status(200).json({
      success: true,
      uploadURL,
      key,
    });
  } catch (error) {
    console.error("Event Capsule presigned URL error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to generate presigned URL",
      error: error.message,
    });
  }
});

const activeSupplierFolders = new Set();
router.post("/supplier-upload-done", async (req, res) => {
  try {
    const { folderName, userId, subFolderId } = req.body;

    if (!folderName || !userId) {
      return res.status(422).json({
        success: false,
        message: "folderName and userId are required",
      });
    }

    const cleanFolderName = String(folderName).replace(/\/+$/, "");
    const supplierId = String(userId);

    if (cleanFolderName !== `recentWork_${supplierId}`) {
      return res.status(403).json({
        success: false,
        message: "Invalid folder for this supplier",
      });
    }

    const folder = await Folder.findOne({
      folderName: cleanFolderName,
      customerId: supplierId,
    })
      .select("_id")
      .lean();

    if (!folder) {
      return res.status(404).json({
        success: false,
        message: "Folder not found",
      });
    }

    const folderId = String(folder._id);

    if (activeSupplierFolders.has(folderId)) {
      return res.status(202).json({
        success: true,
        alreadyRunning: true,
        message: "Processing is already running for this folder",
      });
    }

    if (subFolderId) {
      await Folder.updateOne(
        { _id: folderId, "subFolders._id": String(subFolderId) },
        { $set: { "subFolders.$.isFromSupplierDone": true } }
      );
    }

    processSupplierS3Folder({
      folderId,
      folderName: cleanFolderName,
      userId: supplierId,
      subFolderId: subFolderId ? String(subFolderId) : null,
    }).catch((error) => {
      console.error("❌ Supplier S3 background processing failed:", error);
    });

    return res.status(202).json({
      success: true,
      message: "Supplier upload marked as done and processing started",
      data: { folderId },
    });
  } catch (error) {
    console.error("❌ Supplier upload done error:", error);
    return res.status(500).json({
      success: false,
      message: "Something went wrong",
    });
  }
});


const toInclusionKey = (name) => {
  const value = String(name || "").trim();

  if (value === "EditedVideo") {
    return "editedVideos";
  }

  return value.charAt(0).toLowerCase() + value.slice(1);
};

router.post("/supplier-order-upload-done", async (req, res) => {
  try {
    const { folderName, userId, orderId, inclusionType  } = req.body;

    const cleanInclusionType = toInclusionKey(inclusionType);

    if (!folderName || !userId || !orderId || !inclusionType) {
      return res.status(422).json({
        success: false,
        message: "folderName, orderId and userId are required",
      });
    }

    const cleanFolderName = folderName;

    const supplierId = String(userId);


    const folder = await Folder.findOne({
      folderName: cleanFolderName,
    })
      .select("_id")
      .lean();

    if (!folder) {
      return res.status(404).json({
        success: false,
        message: "Folder not found",
      });
    }

    const folderId = String(folder._id);


    const now = new Date();

    const existingInclusion = await Folder.findOne({
      _id: folderId,
      "appUploadInclusions.inclusionType": cleanInclusionType,
    }).select("_id");

    if (existingInclusion) {
      await Folder.updateOne(
        {
          _id: folderId,
          "appUploadInclusions.inclusionType": cleanInclusionType,
        },
        {
          $set: {
            "appUploadInclusions.$.value": true,
            "appUploadInclusions.$.updatedAt": now,
          },
        }
      );
    } else {
      await Folder.updateOne(
        { _id: folderId },
        {
          $push: {
            appUploadInclusions: {
              inclusionType: cleanInclusionType, 
              value: true,
              startedAt: now,
              updatedAt: now,
            },
          },
        }
      );
    }

    // if (activeSupplierFolders.has(folderId)) {
    //   return res.status(202).json({
    //     success: true,
    //     message: "Folder processing is already running",
    //     data: { folderId },
    //   });
    // }

    processSupplierOrderS3Folder({
      folderId,
      folderName: cleanFolderName,
      userId: supplierId,
      inclusionType: cleanInclusionType,
      orderId,
    }).catch((error) => {
      console.error(
        "Background supplier processing error:",
        error
      );
    });

    return res.status(202).json({
      success: true,
      message: "Supplier upload processing started",
      data: { folderId },
    });
  } catch (error) {
    console.error(
      "supplier-upload-done error:",
      error
    );

    return res.status(500).json({
      success: false,
      message: "Something went wrong",
      error: error.message,
    });
  }
});

const uploadAlbumImage = async (req, res) => {
  let outputPath;

  try {
    const { orderId, imageName, phoneNo } = req.body;

    if (!req.file || !orderId || !imageName) {
      return res.status(400).json({
        success: false,
        message: "Image, orderId and imageName are required"
      });
    }

    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found"
      });
    }

    // Generate thumbnail
    const finalImageName = `${path.parse(imageName).name}.webp`;

    outputPath = path.join(
      path.dirname(req.file.path),
      `processed_${Date.now()}.webp`
    );

    await generateThumbnail(
      req.file.path,
      outputPath
    );

    // Upload to S3
    const result = await uploadFileToS3(
      outputPath,
      finalImageName,
      `album_upload/${orderId}`,
      phoneNo || "",
      "image/webp"
    );

    // Save only image URL
    await Order.findByIdAndUpdate(
      orderId,
      {
        $push: {
          albumImages: result.Location
        },
        $set: {
          isAlbumVerified: false
        }
      }
    );

    return res.status(200).json({
      success: true,
      message: "Album image uploaded successfully",
      imageUrl: result.Location
    });

  } catch (error) {
    console.error("Album upload error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to upload album image"
    });

  } finally {
    // Delete temporary files
    if (req.file?.path && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }

    if (outputPath && fs.existsSync(outputPath)) {
      fs.unlinkSync(outputPath);
    }
  }
};

router.post(
  "/upload-album-image",
  upload.single("image"),
  uploadAlbumImage
);



router.post("/save-raw-video-clips", async (req, res) => {
  try {
    const { folderId, files } = req.body;

    if (!folderId || !Array.isArray(files) || !files.length) {
      return res.status(400).json({
        success: false,
        message: "folderId and files are required",
      });
    }

    const folder = await Folder.findById(folderId);

    if (!folder) {
      return res.status(404).json({
        success: false,
        message: "Folder not found",
      });
    }

    const bucket = process.env.S3_BUCKET_NAME;
    const prefix = "rawVideoClips/";

    const newFiles = [];

    for (const file of files) {
      const { key, fileName, fileType } = file;

      if (
        !key ||
        !key.startsWith(prefix) ||
        !fileName ||
        !fileType
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid file details",
        });
      }

      // Verify file actually exists in S3
      await s3.headObject({
        Bucket: bucket,
        Key: key,
      }).promise();

      // Prevent duplicate entries
      const alreadyExists = (folder.rawVideoClips || []).some(
        (item) => item.s3Key === key
      );

      if (alreadyExists) continue;

      // Generate signed URL (maximum 7 days)
      const fileUrl = s3.getSignedUrl("getObject", {
        Bucket: bucket,
        Key: key,
        Expires: 7 * 24 * 60 * 60,
      });

      newFiles.push({
        fileUrl,
        s3Key: key,
        fileName,
        fileType,
        submittedAt: new Date(),
      });
    }

    if (newFiles.length) {
      folder.rawVideoClips.push(...newFiles);
      await folder.save();
    }

    return res.status(200).json({
      success: true,
      message: "Raw Video Clips saved successfully",
      data: folder.rawVideoClips,
    });

  } catch (error) {
    console.error("Save Raw Video Clips error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to save Raw Video Clips",
      error: error.message,
    });
  }
});

router.get("/download-raw-video-clip", async (req, res) => {
  try {
    const { key } = req.query;

    if (!key || !key.startsWith("rawVideoClips/")) {
      return res.status(400).json({
        success: false,
        message: "Invalid file key",
      });
    }

    const params = {
      Bucket: process.env.S3_BUCKET_NAME,
      Key: key,
      Expires: 300,
      ResponseContentDisposition: "attachment",
    };

    const downloadUrl = await s3.getSignedUrlPromise(
      "getObject",
      params
    );

    return res.json({
      success: true,
      downloadUrl,
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({
      success: false,
      message: "Download URL generation failed",
    });
  }
});


module.exports = router;
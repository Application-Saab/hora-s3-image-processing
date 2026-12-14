const fs = require("fs"); // for readFileSync
const fsPromise = require("fs").promises;
const sharp = require("sharp");
const AWS = require("aws-sdk");
const multer = require("multer");
const path = require("path");
const ffmpeg = require("fluent-ffmpeg");
require("dotenv").config();
const { Upload } = require("@aws-sdk/lib-storage");
const { S3Client } = require("@aws-sdk/client-s3");
const os = require("os");

// const s3Client = new S3Client({
//   region: process.env.AWS_REGION,
//   credentials: {
//     accessKeyId: process.env.AWS_ACCESS_KEY_ID,
//     secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
//   },
// });

sharp.concurrency(1);
sharp.cache(false);

const s3Client = new S3Client({
  region: process.env.AWS_REGION || "ap-south-1",
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

// AWS S3 config
const s3 = new AWS.S3({
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  region: process.env.AWS_REGION,
});

// =======================
// Upload file to S3
// =======================
const uploadFileToS3 = async (
  filePath,
  fileName,
  folderPath,
  phoneNo,
  contentType,
) => {
  console.log("Uploading to S3:", fileName);

  if (fs.existsSync(filePath)) {
    const stats = fs.statSync(filePath);
    console.log("Upload file size (KB):", (stats.size / 1024).toFixed(2));
  }

  const fileContent = fs.readFileSync(filePath);

  const params = {
    Bucket: process.env.S3_BUCKET_NAME,
    Key: `${folderPath}/${fileName}`,
    Body: fileContent,
    ContentType: contentType || "image/jpeg",
    Metadata: {
      phoneNo: phoneNo,
    },
  };

  // return s3.upload(params).promise();
  try {
    const result = await s3.upload(params).promise();
    console.log("UPLOAD SUCCESS:", fileName);
    return result;
  } catch (err) {
    console.log("❌ S3 UPLOAD ERROR for:", fileName);
    console.log("Status Code:", err.statusCode);
    console.log("Error Code:", err.code);
    console.log("Error Message:", err.message);
    console.log("Full Error:", JSON.stringify(err, null, 2));
    throw err;
  }
};

const uploadFileToS3Wonderland = async ({
  filePath,
  key,
  contentType = "application/octet-stream",
  phoneNo,
}) => {
  const fileStream = fs.createReadStream(filePath);

  const params = {
    Bucket: process.env.S3_BUCKET_NAME,
    Key: key,
    Body: fileStream,
    ContentType: contentType,
    ...(phoneNo && {
      Metadata: {
        phoneNo: String(phoneNo),
      },
    }),
  };

  return s3.upload(params).promise();
};



//delete with retry
const deleteFileWithRetry = async (filePath, retries = 3, delay = 100) => {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await fs.unlinkSync(filePath);
      console.log(`Successfully deleted file: ${filePath}`);
      return;
    } catch (err) {
      console.error(
        `Attempt ${attempt} to delete file ${filePath} failed:`,
        err.message,
      );
      if (attempt === retries) {
        console.error(
          `Failed to delete file ${filePath} after ${retries} attempts`,
        );
        return; // Don't throw error to avoid interrupting the response
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
};



// S3 High-Performance Multipart Upload Utility
const uploadVideoParts = async (
  filePath,
  fileName,
  folderName = "test_uploads",
  contentType = "video/mp4",
  { partSize = 25 * 1024 * 1024, queueSize = 3 } = {}
) => {
  console.log(`\n☁️  STARTING S3 MULTIPART UPLOAD: ${fileName}`);

  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found at: ${filePath}`);
  }

  const stats = fs.statSync(filePath);
  console.log(`📦 Upload File size: ${(stats.size / 1024 / 1024).toFixed(2)} MB`);

  const bucket = process.env.S3_BUCKET_NAME || "photography-hora";
  const key = `${folderName}/${fileName}`;
  const fileStream = fs.createReadStream(filePath);

  const parallelUploadToS3 = new Upload({
    client: s3Client,
    params: {
      Bucket: bucket,
      Key: key,
      Body: fileStream,
      ContentType: contentType,
    },
    partSize,
    queueSize,
    leavePartsOnError: false,
  });

  parallelUploadToS3.on("httpUploadProgress", (progress) => {
    if (progress.total) {
      const percentage = ((progress.loaded / progress.total) * 100).toFixed(1);
      console.log(`⏳ S3 Upload (${fileName}): ${percentage}%`);
    }
  });

  const result = await parallelUploadToS3.done();
  console.log(`✅ S3 UPLOAD SUCCESS: ${fileName}`);

  return {
    ...result,
    Key: result.Key || key,
    Location:
      result.Location ||
      `https://${bucket}.s3.${process.env.AWS_REGION}.amazonaws.com/${key}`,
  };
};



const compressVideo = (
  inputPath,
  outputPath,
  crf = 26,             // 22 ki jagah 26-28 fast aur chhoti file banata hai
  codec = "libx264"     // libx265 ki jagah libx264 (5x kam CPU use karta hai)
) => {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    console.log(`🎬 COMPRESSION START | Codec: ${codec} | CRF: ${crf}`);

    const presetOption = codec === "libsvtav1" ? "-preset 8" : "-preset veryfast";

    ffmpeg(inputPath)
      .videoCodec(codec)
      .videoFilters("scale=-2:'min(1080,ih)'")
      .outputOptions([
        `-crf ${crf}`,
        presetOption,
        "-threads 1",            // 0 hata kar 1 kiya (Sirf 1 CPU core use karega)
        "-pix_fmt yuv420p",
        "-c:a aac",
        "-b:a 96k",
        "-movflags +faststart",
        ...(codec === "libx265" ? ["-tag:v hvc1"] : []),
        ...(codec === "libsvtav1" ? ["-svtav1-params tune=0:lp=1"] : []),
      ])
      .on("progress", (p) => {
        if (p.percent) console.log(`⏳ ${codec} CRF ${crf}: ${p.percent.toFixed(1)}%`);
      })
      .on("end", () => {
        console.log(`✅ COMPRESSION DONE | ${((Date.now() - startTime) / 1000).toFixed(2)}s`);
        resolve(outputPath);
      })
      .on("error", (err) => {
        console.log(`❌ COMPRESSION FAILED:`, err.message);
        reject(err);
      })
      .save(outputPath);
  });
};

const formatMs = (ms) => {
  const totalSec = Math.floor(ms / 1000);
  return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`;
};

const compressVideoInChunks = async (
  inputPath,
  outputPath,
  crf = 26,              
  codec = "libx264",
  chunkDuration = 300,   
  parallelCount = 1,
  preset = "veryfast"
) => {
  const tempDir = path.dirname(outputPath);
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const chunkFiles = [];
  const listFile = path.join(tempDir, `concat_${runId}.txt`);
  const startedAt = Date.now();

  try {
    // 1) Probe metadata
    const metadata = await new Promise((resolve, reject) => {
      ffmpeg.ffprobe(inputPath, (err, data) => {
        if (err) return reject(err);
        resolve(data);
      });
    });

    const totalDuration = Number(metadata.format.duration);
    if (!totalDuration || !Number.isFinite(totalDuration)) {
      throw new Error("Unable to detect video duration");
    }

    const vStream = metadata.streams.find((s) => s.codec_type === "video");
    const rate =
      vStream && vStream.avg_frame_rate && vStream.avg_frame_rate !== "0/0"
        ? vStream.avg_frame_rate
        : vStream?.r_frame_rate || "30/1";
    const [n, d] = rate.split("/").map(Number);
    const fps = d ? n / d : n;

    const videoFilters = [];
    if (fps > 31) videoFilters.push("fps=30");
    videoFilters.push("scale=-2:'min(1080,ih)'");

    const cpuCount = os.cpus().length;
    const effectiveParallel = cpuCount <= 2 ? 1 : Math.min(parallelCount, Math.ceil(totalDuration / chunkDuration));
    const threadsPerProcess = Math.max(1, Math.floor(cpuCount / effectiveParallel));
    const totalChunks = Math.ceil(totalDuration / chunkDuration);

    console.log(`🎬 Duration: ${Math.round(totalDuration)}s | Chunks: ${totalChunks} | Parallel: ${effectiveParallel} | Threads/proc: ${threadsPerProcess}`);

    for (let i = 0; i < totalChunks; i++) {
      chunkFiles.push(path.join(tempDir, `chunk_${runId}_${i}.mp4`));
    }

    let nextChunk = 0;
    let completedChunks = 0;
    const encodeStartedAt = Date.now();

    const worker = async () => {
      while (true) {
        const index = nextChunk++;
        if (index >= totalChunks) return;

        const startTime = index * chunkDuration;
        const duration = Math.min(chunkDuration, totalDuration - startTime);
        const chunkStartedAt = Date.now();

        console.log(`🚀 Chunk ${index + 1}/${totalChunks} started`);

        await new Promise((resolve, reject) => {
          ffmpeg(inputPath)
            .inputOptions([`-ss ${startTime}`]) 
            .outputOptions([
              `-t ${duration}`,
              `-c:v ${codec}`,
              `-vf ${videoFilters.join(",")}`, 
              `-preset ${preset}`,
              `-crf ${crf}`,
              "-maxrate 2500k",                
              "-bufsize 5000k",
              `-threads 1`,
              "-pix_fmt yuv420p",
              "-profile:v high",
              "-level 4.1",
              "-c:a aac",
              "-b:a 96k",
              "-avoid_negative_ts make_zero",
            ])
            .on("end", () => {
              completedChunks++;
              console.log(`✅ Chunk ${index + 1}/${totalChunks} done in ${formatMs(Date.now() - chunkStartedAt)}`);
              resolve();
            })
            .on("error", (err) => reject(new Error(`Chunk ${index + 1} failed: ${err.message}`)))
            .save(chunkFiles[index]);
        });
      }
    };

    await Promise.all(Array.from({ length: effectiveParallel }, () => worker()));
    console.log(`📊 All chunks encoded in ${formatMs(Date.now() - encodeStartedAt)}`);

    // 3) Merge
    const mergeStartedAt = Date.now();
    const concatContent = chunkFiles
      .map((file) => `file '${file.replace(/'/g, "'\\''")}'`)
      .join("\n");

    await fsPromise.writeFile(listFile, concatContent);

    await new Promise((resolve, reject) => {
      ffmpeg()
        .input(listFile)
        .inputOptions(["-f concat", "-safe 0"])
        .outputOptions(["-c copy", "-movflags +faststart"])
        .on("end", resolve)
        .on("error", reject)
        .save(outputPath);
    });

    console.log(`✅ Merge done in ${formatMs(Date.now() - mergeStartedAt)} | Total: ${formatMs(Date.now() - startedAt)}`);
    return outputPath;
  } finally {
    await Promise.all([
      ...chunkFiles.map((file) => fsPromise.unlink(file).catch(() => { })),
      fsPromise.unlink(listFile).catch(() => { }),
    ]);
  }
};



// =======================
// Generate Thumbnail
// =======================
const generateThumbnail = async (
  inputPath,
  outputPath,
  rotation = 0
) => {
  if (inputPath && fs.existsSync(inputPath)) {
    console.log("inputPath =====", inputPath, "EXISTS OR NOT ", fs.existsSync(inputPath));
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

    const outputBuffer = await image
      .resize({
        width: 1080,
        withoutEnlargement: true
      })
      .webp({ quality: 80 })
      .withMetadata({ orientation: 1 })
      .toBuffer();

    await fsPromise.writeFile(outputPath, outputBuffer);

    console.log(
      `Thumbnail saved at: ${outputPath} (Size: ${(
        outputBuffer.length / 1024
      ).toFixed(2)} KB)`
    );
  } catch (error) {
    console.error(
      "Error generating thumbnail:",
      error
    );

    throw error;
  }
};

// =======================
// Generate Thumbnail
// =======================
// =======================
// Generate Thumbnail (Defined ABOVE the route)
// =======================
const generateThumbnail306 = async (
  inputPath,
  outputPath,
  rotation = 0,
  width = 450,
  height = 450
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

    const outputBuffer = await image
      .resize({
        width,
        height,
        fit: "cover",
        position: sharp.strategy.entropy,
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

const generateThumbnailVenue = async (
  inputPath,
  outputPath,
  rotation = 0,
  options = {}
) => {
  const {
    width = 1080,
    height = null,
    quality = 80,
    fit = "inside",
  } = options;

  try {
    let image = sharp(inputPath);

    if ([90, 180, 270].includes(rotation)) {
      image = image.rotate(rotation);
    } else {
      image = image.rotate();
    }

    const resizeOptions = {
      width,
      withoutEnlargement: true,
      fit,
    };

    if (height) {
      resizeOptions.height = height;
    }

    const outputBuffer = await image
      .resize(resizeOptions)
      .webp({ quality })
      .withMetadata({ orientation: 1 })
      .toBuffer();

    await fsPromise.writeFile(outputPath, outputBuffer);

    console.log(
      `Thumbnail (${width}x${height || "auto"}) saved: ${outputPath} (${(
        outputBuffer.length / 1024
      ).toFixed(2)} KB)`
    );
  } catch (error) {
    console.error("Error generating thumbnail:", error);
    throw error;
  }
};


async function create2880Image(inputPath, outputPath) {
  await sharp(inputPath)
    .resize({
      width: 2880,
      withoutEnlargement: true
    })
    .jpeg({ quality: 85 })
    .withMetadata()
    .toFile(outputPath);
}


async function createCustomSizeImage(
  inputPath,
  outputPath,
  { width, height, withoutEnlargement = true, quality = 85 } = {}
) {
  await sharp(inputPath)
    .resize({
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(width && height ? { fit: "fill" } : {}),
      withoutEnlargement,
    })
    .jpeg({ quality })
    .withMetadata()
    .toFile(outputPath);
}

async function rotateImageInPlace(inputPath, rotation = 0) {
  let image = sharp(inputPath);

  if ([90, 180, 270].includes(rotation)) {
    image = image.rotate(rotation);
  } else {
    image = image.rotate();
  }

  const outputBuffer = await image
    .jpeg({ quality: 85 })
    .withMetadata({ orientation: 1 })
    .toBuffer();

  await fs.promises.writeFile(inputPath, outputBuffer);
}


async function resizeImage(
  inputPath,
  outputPath,
  targetWidth,
  rotation = 0
) {
  const image = sharp(inputPath);

  const metadata = await image.metadata();

  console.log("IMAGE METADATA =================");
  console.log({
    width: metadata.width,
    height: metadata.height,
    orientation: metadata.orientation,
    format: metadata.format
  });

  let processedImage = image;

  if ([90, 180, 270].includes(rotation)) {
    console.log(
      `🔄 2880 IMAGE ROTATION APPLYING: ${rotation}°`
    );

    processedImage = processedImage.rotate(rotation);
  } else {
    processedImage = processedImage.rotate();
  }

  await processedImage
    .resize({
      width: targetWidth,
      withoutEnlargement: true
    })
    .jpeg({ quality: 85 })
    .withMetadata()
    .toFile(outputPath);
}

const TEMP_DIR = path.join(process.cwd(), "tempUploads");

if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadPath = path.join(__dirname, "tempUploads");
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    cb(null, uploadPath);
  },
  filename: (req, file, cb) => {
    cb(null, `${Date.now()}_${file.originalname}`);
  },
});

const upload = multer({ storage });

try {
  const ffmpegStatic = require("ffmpeg-static");
  if (ffmpegStatic) ffmpeg.setFfmpegPath(ffmpegStatic);
} catch (e) {
  // ffmpeg-static not installed — fluent-ffmpeg will try system ffmpeg (/usr/bin/ffmpeg)
}


const generateVideoPreview = (
  inputPath,
  outputPath,
  duration = 4,
  start = 0,
) => {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    console.log("🎬 Video preview generation started...");

    const outDir = path.dirname(outputPath);
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

    ffmpeg(inputPath)
      .setStartTime(start)
      .setDuration(duration)
      .videoCodec("libx264")
      .outputOptions([
        "-threads 1",            // Single CPU core limit add kiya
        "-crf 28",
        "-preset veryfast",
        "-movflags +faststart",
        "-pix_fmt yuv420p",
        "-an",
      ])
      .size("640x?")
      .on("end", () => {
        const endTime = Date.now();
        const timeTaken = ((endTime - startTime) / 1000).toFixed(2);
        console.log(`✅ Video preview generated in ${timeTaken} seconds`);
        resolve(outputPath);
      })
      .on("error", (err) => {
        const endTime = Date.now();
        const timeTaken = ((endTime - startTime) / 1000).toFixed(2);
        console.log(`❌ Failed after ${timeTaken} seconds Error : ${err}`);
        reject(err);             // 'throw err' hata diya taaki server crash na ho
      })
      .save(outputPath);
  });
};



const formatDuration = (seconds) => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
};

const getVideoDuration = (filePath) => {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) {
        console.error("FFprobe error:", err);
        resolve("");
      } else {
        const duration = metadata?.format?.duration;
        resolve(duration ? formatDuration(parseFloat(duration)) : "");
      }
    });
  });
};

module.exports = {
  uploadFileToS3,
  uploadFileToS3Wonderland,
  generateThumbnail,
  generateThumbnailVenue,
  resizeImage,
  generateVideoPreview,
  compressVideo,
  uploadVideoParts,
  upload,
  TEMP_DIR,
  deleteFileWithRetry,
  getVideoDuration,
  compressVideoInChunks,
  create2880Image,
  rotateImageInPlace,
  generateThumbnail306,
  createCustomSizeImage,
};

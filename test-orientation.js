const sharp = require("sharp");
const ort = require("onnxruntime-node");

async function main() {
  const modelPath = "./models/orientation_model_v2_0.9882.onnx";
  const imagePath = "./test-image-270.jpg";

  console.log("Loading ONNX model...");
  const session = await ort.InferenceSession.create(modelPath);

  console.log("Preprocessing image...");
  const { data } = await sharp(imagePath)
    .resize(416, 416, { fit: "cover" })
    .extract({ left: 16, top: 16, width: 384, height: 384 })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  const means = [0.485, 0.456, 0.406];
  const stds = [0.229, 0.224, 0.225];
  const input = new Float32Array(3 * 384 * 384);

  for (let y = 0; y < 384; y++) {
    for (let x = 0; x < 384; x++) {
      for (let c = 0; c < 3; c++) {
        const pixel = data[(y * 384 + x) * 3 + c] / 255;
        input[c * 384 * 384 + y * 384 + x] =
          (pixel - means[c]) / stds[c];
      }
    }
  }

  console.log("Running prediction...");
  const tensor = new ort.Tensor("float32", input, [1, 3, 384, 384]);
  const result = await session.run({ input: tensor });

  const scores = Array.from(result.output.data);
  const predictedClass = scores.indexOf(Math.max(...scores));

  console.log("Raw scores:", scores);
  console.log("Predicted class:", predictedClass);
}

main().catch(console.error);

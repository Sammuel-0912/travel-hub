/**
 * 在手機端先壓縮再上傳：長邊 1280px、JPEG 0.8，5~8 MB 原圖約剩 200 KB。
 * 這樣漫遊網路只需上傳壓縮後的檔案。瀏覽器解不開的格式（例如桌機 Chrome 的 HEIC）
 * 就原檔上傳，交給後端 Pillow 處理。
 */
export async function compressImage(file: File, maxSize = 1280, quality = 0.8): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', quality),
    )
  } catch {
    return file
  }
}

export const formatBytes = (n: number) => (n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

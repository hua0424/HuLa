import Foundation
import PhotosUI
import Tauri
import UIKit
import UniformTypeIdentifiers

struct PickImagesArgs: Decodable {
  let multiple: Bool?
}

struct OpenLocalFileArgs: Decodable {
  let path: String
}

private let safeBitmapExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "webp"]

@available(iOS 14, *)
class HulaPlugin: Plugin, PHPickerViewControllerDelegate, UIDocumentInteractionControllerDelegate {
  private var pendingPickInvoke: Invoke?
  private var documentController: UIDocumentInteractionController?

  @objc public func pickImages(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PickImagesArgs.self)
    let allowMultiple = args.multiple ?? false

    DispatchQueue.main.async {
      if self.pendingPickInvoke != nil {
        invoke.reject("An image picker session is already active")
        return
      }
      guard let viewController = self.manager.viewController else {
        invoke.reject("Unable to locate presenting view controller")
        return
      }

      var configuration = PHPickerConfiguration()
      configuration.filter = .images
      configuration.selectionLimit = allowMultiple ? 0 : 1

      let picker = PHPickerViewController(configuration: configuration)
      picker.delegate = self
      picker.modalPresentationStyle = .fullScreen
      self.pendingPickInvoke = invoke
      viewController.present(picker, animated: true, completion: nil)
    }
  }

  @objc public func openLocalFile(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(OpenLocalFileArgs.self)
    let trimmed = args.path.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      invoke.reject("File path is empty")
      return
    }

    let fileUrl: URL
    if trimmed.lowercased().hasPrefix("file://"), let parsed = URL(string: trimmed), parsed.isFileURL {
      fileUrl = parsed
    } else {
      fileUrl = URL(fileURLWithPath: trimmed)
    }

    guard FileManager.default.fileExists(atPath: fileUrl.path) else {
      invoke.reject("File does not exist at path: \(fileUrl.path)")
      return
    }

    DispatchQueue.main.async {
      guard let viewController = self.manager.viewController else {
        invoke.reject("Unable to locate presenting view controller")
        return
      }

      let controller = UIDocumentInteractionController(url: fileUrl)
      controller.delegate = self
      self.documentController = controller

      if controller.presentPreview(animated: true) {
        invoke.resolve()
        return
      }

      let anchor = CGRect(
        x: viewController.view.bounds.midX,
        y: viewController.view.bounds.midY,
        width: 1,
        height: 1
      )
      if controller.presentOptionsMenu(from: anchor, in: viewController.view, animated: true)
        || controller.presentOpenInMenu(from: anchor, in: viewController.view, animated: true)
      {
        invoke.resolve()
        return
      }

      self.documentController = nil
      invoke.reject("Unable to present QuickLook preview or share sheet for file")
    }
  }

  public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true, completion: nil)

    guard let invoke = self.pendingPickInvoke else {
      return
    }
    self.pendingPickInvoke = nil

    if results.isEmpty {
      invoke.resolve(["paths": [String]()])
      return
    }

    let group = DispatchGroup()
    let lock = NSLock()
    var resolvedPaths = Array<String?>(repeating: nil, count: results.count)
    var firstError: String?

    for (index, result) in results.enumerated() {
      let provider = result.itemProvider
      guard provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) else {
        lock.lock()
        if firstError == nil {
          firstError = "Selected asset is not a supported image"
        }
        lock.unlock()
        continue
      }

      group.enter()
      provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { sourceUrl, error in
        defer { group.leave() }

        if let error = error {
          lock.lock()
          if firstError == nil {
            firstError = error.localizedDescription
          }
          lock.unlock()
          return
        }

        guard let sourceUrl = sourceUrl else {
          lock.lock()
          if firstError == nil {
            firstError = "Failed to load selected image file"
          }
          lock.unlock()
          return
        }

        do {
          let stagedUrl = try self.stagePickedImageToTemp(sourceUrl)
          lock.lock()
          resolvedPaths[index] = stagedUrl.path
          lock.unlock()
        } catch {
          lock.lock()
          if firstError == nil {
            firstError = error.localizedDescription
          }
          lock.unlock()
        }
      }
    }

    group.notify(queue: .main) {
      if let errorMessage = firstError {
        invoke.reject(errorMessage)
        return
      }
      invoke.resolve(["paths": resolvedPaths.compactMap { $0 }])
    }
  }

  private func stagePickedImageToTemp(_ sourceUrl: URL) throws -> URL {
    let tempDir = FileManager.default.temporaryDirectory
    let ext = sourceUrl.pathExtension.lowercased()
    let uniquePrefix = UUID().uuidString

    if safeBitmapExtensions.contains(ext) {
      let fileName = sourceUrl.lastPathComponent.isEmpty ? "image.\(ext)" : sourceUrl.lastPathComponent
      let destUrl = tempDir.appendingPathComponent("\(uniquePrefix)-\(fileName)")
      if FileManager.default.fileExists(atPath: destUrl.path) {
        try FileManager.default.removeItem(at: destUrl)
      }
      try FileManager.default.copyItem(at: sourceUrl, to: destUrl)
      return destUrl
    }

    // HEIC/HEIF 及其他非 4 种安全位图格式透明转码为 JPEG 落盘 temporaryDirectory
    guard let image = UIImage(contentsOfFile: sourceUrl.path),
      let jpegData = image.jpegData(compressionQuality: 0.9)
    else {
      throw NSError(
        domain: "tauri-plugin-hula",
        code: -1,
        userInfo: [NSLocalizedDescriptionKey: "Failed to transcode image to JPEG: \(sourceUrl.lastPathComponent)"]
      )
    }

    let baseName = sourceUrl.deletingPathExtension().lastPathComponent
    let safeBase = baseName.isEmpty ? "image" : baseName
    let destUrl = tempDir.appendingPathComponent("\(uniquePrefix)-\(safeBase).jpg")
    try jpegData.write(to: destUrl, options: .atomic)
    return destUrl
  }

  public func documentInteractionControllerViewControllerForPreview(
    _ controller: UIDocumentInteractionController
  ) -> UIViewController {
    return self.manager.viewController ?? UIViewController()
  }

  public func documentInteractionControllerDidEndPreview(
    _ controller: UIDocumentInteractionController
  ) {
    if self.documentController === controller {
      self.documentController = nil
    }
  }

  public func documentInteractionControllerDidDismissOptionsMenu(
    _ controller: UIDocumentInteractionController
  ) {
    if self.documentController === controller {
      self.documentController = nil
    }
  }
}

@_cdecl("init_plugin_hula")
func initPlugin() -> Plugin {
  return HulaPlugin()
}

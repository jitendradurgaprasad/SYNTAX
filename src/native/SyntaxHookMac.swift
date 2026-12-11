import Cocoa
import ApplicationServices
import Foundation

private let emitLock = NSLock()
private let pidLock = NSLock()
private let seqLock = NSLock()

private var ignorePids = Set<pid_t>()
private var selectionEnabled = true

private var eventTap: CFMachPort?
private var runLoopSource: CFRunLoopSource?

private var chordFired = false
private var shiftOptArmed = false
private var chordDirty = false
private var lastHotkeyTime: TimeInterval = 0

private var mouseDown = false
private var downPt = CGPoint.zero
private var lastClickPt = CGPoint.zero
private var lastClickTime: TimeInterval = 0
private var selectionSeq: Int32 = 0

private func nextSelectionSeq() -> Int32 {
    seqLock.lock()
    defer { seqLock.unlock() }
    selectionSeq += 1
    return selectionSeq
}

private func currentSelectionSeq() -> Int32 {
    seqLock.lock()
    defer { seqLock.unlock() }
    return selectionSeq
}

private func emit(_ json: String) {
    emitLock.lock()
    defer { emitLock.unlock() }
    if let data = (json + "\n").data(using: .utf8) {
        FileHandle.standardOutput.write(data)
    }
}

private func jsonEscape(_ s: String) -> String {
    var out = "\""
    for scalar in s.unicodeScalars {
        switch scalar.value {
        case 0x22: out += "\\\""
        case 0x5C: out += "\\\\"
        case 0x08: out += "\\b"
        case 0x0C: out += "\\f"
        case 0x0A: out += "\\n"
        case 0x0D: out += "\\r"
        case 0x09: out += "\\t"
        case 0x00..<0x20:
            out += String(format: "\\u%04X", scalar.value)
        default:
            out.unicodeScalars.append(scalar)
        }
    }
    out += "\""
    return out
}

private func isIgnoredPid(_ pid: pid_t) -> Bool {
    pidLock.lock()
    defer { pidLock.unlock() }
    return ignorePids.contains(pid)
}

private func addIgnoredPid(_ pid: pid_t) {
    pidLock.lock()
    ignorePids.insert(pid)
    pidLock.unlock()
}

private func isIgnoredWindowAtPoint(_ pt: CGPoint) -> Bool {
    let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return false
    }
    for info in infoList {
        guard let layer = info[kCGWindowLayer as String] as? Int, layer >= 0 else { continue }
        guard let boundsDict = info[kCGWindowBounds as String] as? [String: Any],
              let rect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary) else { continue }
        if rect.contains(pt) {
            if let ownerPid = info[kCGWindowOwnerPID as String] as? Int32 {
                return isIgnoredPid(ownerPid)
            }
            return false
        }
    }
    return false
}

private func sendCommandKey(_ keyCode: CGKeyCode) {
    guard let src = CGEventSource(stateID: .hidSystemState),
          let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true),
          let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false) else {
        return
    }
    down.flags = .maskCommand
    up.flags = .maskCommand
    down.post(tap: .cghidEventTap)
    usleep(20_000)
    up.post(tap: .cghidEventTap)
}

private func tryGetAxSelection(pid: pid_t) -> (text: String?, anchor: CGPoint?) {
    let appEl = AXUIElementCreateApplication(pid)
    var focusedRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(appEl, kAXFocusedUIElementAttribute as CFString, &focusedRef) == .success,
          let focusedObj = focusedRef else {
        return (nil, nil)
    }
    let focusedEl = focusedObj as! AXUIElement

    var selectedText: String?
    var textRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(focusedEl, kAXSelectedTextAttribute as CFString, &textRef) == .success,
       let text = textRef as? String, !text.isEmpty {
        selectedText = text
    }

    var anchor: CGPoint?
    var posRef: CFTypeRef?
    var sizeRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(focusedEl, kAXPositionAttribute as CFString, &posRef) == .success,
       let posVal = posRef {
        var pt = CGPoint.zero
        if AXValueGetValue(posVal as! AXValue, .cgPoint, &pt) {
            var useAnchor = true
            if AXUIElementCopyAttributeValue(focusedEl, kAXSizeAttribute as CFString, &sizeRef) == .success,
               let sizeVal = sizeRef {
                var sz = CGSize.zero
                if AXValueGetValue(sizeVal as! AXValue, .cgSize, &sz), sz.height > 220 {
                    useAnchor = false
                }
            }
            if useAnchor {
                anchor = pt
            }
        }
    }

    return (selectedText, anchor)
}

private func tryGetClipboardProbe() -> String? {
    let pb = NSPasteboard.general
    let prevCount = pb.changeCount
    let prevText = pb.string(forType: .string)

    // Cmd + C (keyCode 8 = ANSI_C)
    sendCommandKey(8)

    var copied: String?
    for _ in 0..<10 {
        usleep(35_000)
        if pb.changeCount != prevCount {
            if let text = pb.string(forType: .string), !text.isEmpty {
                copied = text
                break
            }
        }
    }

    // Restore previous clipboard content if our probe changed it
    if pb.changeCount != prevCount {
        pb.clearContents()
        if let prevText = prevText {
            pb.setString(prevText, forType: .string)
        }
    }

    return copied
}

private func handlePotentialSelection(seq: Int32, pt: CGPoint) {
    usleep(90_000)
    if currentSelectionSeq() != seq { return }

    guard let fgApp = NSWorkspace.shared.frontmostApplication else { return }
    let pid = fgApp.processIdentifier
    if isIgnoredPid(pid) || isIgnoredWindowAtPoint(pt) { return }

    let ax = tryGetAxSelection(pid: pid)
    var text = ax.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

    if text.isEmpty {
        text = tryGetClipboardProbe()?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    if text.count < 2 || text.count > 15000 { return }

    let anchor = ax.anchor ?? pt
    let json = "{\"type\":\"selection\",\"text\":" + jsonEscape(text) +
        ",\"x\":" + String(Int(anchor.x.rounded())) +
        ",\"y\":" + String(Int(anchor.y.rounded())) +
        ",\"hwnd\":" + String(pid) + "}"
    emit(json)
}

private func handleEvent(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let tap = eventTap {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
        return Unmanaged.passUnretained(event)
    }

    if type == .flagsChanged {
        let flags = event.flags
        let ctrl = flags.contains(.maskControl)
        let cmd = flags.contains(.maskCommand)
        let shift = flags.contains(.maskShift)
        let opt = flags.contains(.maskAlternate)
        let anyMod = ctrl || cmd || shift || opt

        if !anyMod {
            if shiftOptArmed && !chordDirty && !chordFired {
                let now = ProcessInfo.processInfo.systemUptime
                if now - lastHotkeyTime > 0.4 {
                    lastHotkeyTime = now
                    DispatchQueue.global(qos: .userInitiated).async {
                        emit("{\"type\":\"replace_hotkey\",\"combo\":\"shift+option\"}")
                    }
                }
            }
            shiftOptArmed = false
            chordDirty = false
            chordFired = false
        } else if (ctrl || cmd) && shift && opt && !chordDirty && !chordFired {
            chordFired = true
            shiftOptArmed = false
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastHotkeyTime > 0.4 {
                lastHotkeyTime = now
                DispatchQueue.global(qos: .userInitiated).async {
                    emit("{\"type\":\"hotkey\",\"combo\":\"ctrl+shift+option\"}")
                }
            }
        } else if !ctrl && !cmd && shift && opt && !chordDirty && !chordFired {
            shiftOptArmed = true
        } else {
            shiftOptArmed = false
        }
    } else if type == .keyDown {
        chordDirty = true
        shiftOptArmed = false
    } else if type == .leftMouseDown {
        let pt = event.location
        mouseDown = true
        downPt = pt
        DispatchQueue.global(qos: .userInitiated).async {
            if !isIgnoredWindowAtPoint(pt) {
                emit("{\"type\":\"outside_click\",\"x\":" + String(Int(pt.x.rounded())) +
                    ",\"y\":" + String(Int(pt.y.rounded())) + "}")
            }
        }
    } else if type == .leftMouseUp && mouseDown {
        mouseDown = false
        if selectionEnabled {
            let pt = event.location
            let now = ProcessInfo.processInfo.systemUptime
            let isDrag = abs(pt.x - downPt.x) >= 8 || abs(pt.y - downPt.y) >= 8
            let isDoubleClick = !isDrag && (now - lastClickTime) < 0.48 &&
                abs(pt.x - lastClickPt.x) <= 6 && abs(pt.y - lastClickPt.y) <= 6

            lastClickPt = pt
            lastClickTime = now

            if isDrag || isDoubleClick {
                let seq = nextSelectionSeq()
                DispatchQueue.global(qos: .userInitiated).async {
                    handlePotentialSelection(seq: seq, pt: pt)
                }
            }
        }
    }

    return Unmanaged.passUnretained(event)
}

private func parseIntField(_ line: String, field: String) -> Int64? {
    guard let range = line.range(of: "\"\(field)\"") else { return nil }
    let tail = line[range.upperBound...]
    var digits = ""
    for ch in tail {
        if ch.isNumber || (digits.isEmpty && ch == "-") {
            digits.append(ch)
        } else if !digits.isEmpty {
            break
        }
    }
    return Int64(digits)
}

private func startStdinLoop() {
    DispatchQueue.global(qos: .utility).async {
        while let line = readLine(strippingNewline: true) {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty { continue }

            if trimmed.contains("\"enable_selection\"") {
                selectionEnabled = trimmed.contains("true")
            } else if trimmed.contains("\"ignore_pid\"") {
                if let pidVal = parseIntField(trimmed, field: "pid") {
                    addIgnoredPid(pid_t(pidVal))
                }
            } else if trimmed.contains("\"replace\"") {
                if let targetPid = parseIntField(trimmed, field: "hwnd"), targetPid > 0 {
                    DispatchQueue.global(qos: .userInitiated).async {
                        if let app = NSRunningApplication(processIdentifier: pid_t(targetPid)) {
                            app.activate(options: .activateIgnoringOtherApps)
                        }
                        usleep(80_000)
                        // Cmd + V (keyCode 9 = ANSI_V)
                        sendCommandKey(9)
                    }
                }
            }
        }
        DispatchQueue.main.async {
            CFRunLoopStop(CFRunLoopGetMain())
            exit(0)
        }
    }
}

private func installEventTap() -> Bool {
    let mask =
        (1 << CGEventType.flagsChanged.rawValue) |
        (1 << CGEventType.keyDown.rawValue) |
        (1 << CGEventType.leftMouseDown.rawValue) |
        (1 << CGEventType.leftMouseUp.rawValue)

    guard let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap,
        place: .headInsertEventTap,
        options: .listenOnly,
        eventsOfInterest: CGEventMask(mask),
        callback: { proxy, type, event, _ in
            return handleEvent(proxy: proxy, type: type, event: event)
        },
        userInfo: nil
    ) else {
        return false
    }

    eventTap = tap
    runLoopSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    if let source = runLoopSource {
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    }
    CGEvent.tapEnable(tap: tap, enable: true)
    return true
}

for arg in CommandLine.arguments.dropFirst() {
    if arg.hasPrefix("--ignore-pid="),
       let pidVal = Int32(arg.dropFirst("--ignore-pid=".count)) {
        addIgnoredPid(pid_t(pidVal))
    }
}

startStdinLoop()

if !AXIsProcessTrusted() {
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    _ = AXIsProcessTrustedWithOptions(opts)
    emit("{\"type\":\"permission_needed\",\"platform\":\"darwin\"}")
}

func waitAndInstallTap() {
    if installEventTap() {
        emit("{\"type\":\"ready\"}")
    } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
            waitAndInstallTap()
        }
    }
}

waitAndInstallTap()
CFRunLoopRun()

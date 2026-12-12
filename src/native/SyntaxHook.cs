using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

[assembly: AssemblyTitle("SYNTAX Selection Helper")]
[assembly: AssemblyDescription("Windows selection and hotkey helper for SYNTAX")]
[assembly: AssemblyProduct("SYNTAX")]
[assembly: AssemblyVersion("1.3.11.0")]
[assembly: AssemblyFileVersion("1.3.11.0")]

namespace SyntaxHook
{
    public static class Program
    {
        private const int WH_KEYBOARD_LL = 13;
        private const int WH_MOUSE_LL = 14;

        private const int WM_KEYDOWN = 0x0100;
        private const int WM_KEYUP = 0x0101;
        private const int WM_SYSKEYDOWN = 0x0104;
        private const int WM_SYSKEYUP = 0x0105;

        private const int WM_LBUTTONDOWN = 0x0201;
        private const int WM_LBUTTONUP = 0x0202;

        private const int VK_CONTROL = 0x11;
        private const int VK_LCONTROL = 0xA2;
        private const int VK_RCONTROL = 0xA3;
        private const int VK_SHIFT = 0x10;
        private const int VK_LSHIFT = 0xA0;
        private const int VK_RSHIFT = 0xA1;
        private const int VK_MENU = 0x12;
        private const int VK_LMENU = 0xA4;
        private const int VK_RMENU = 0xA5;

        private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT
        {
            public int x;
            public int y;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSLLHOOKSTRUCT
        {
            public POINT pt;
            public uint mouseData;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KBDLLHOOKSTRUCT
        {
            public uint vkCode;
            public uint scanCode;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool UnhookWindowsHookEx(IntPtr hhk);

        [DllImport("user32.dll")]
        private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
        private static extern IntPtr GetModuleHandle(string lpModuleName);

        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int vKey);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern IntPtr WindowFromPoint(POINT Point);

        [DllImport("user32.dll")]
        private static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);

        private const uint GA_ROOT = 2;

        [DllImport("user32.dll")]
        private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

        [DllImport("user32.dll")]
        private static extern uint MapVirtualKey(uint uCode, uint uMapType);

        [DllImport("user32.dll")]
        private static extern uint GetClipboardSequenceNumber();

        private const uint KEYEVENTF_KEYUP = 0x0002;

        private static IntPtr _kbHook = IntPtr.Zero;
        private static IntPtr _mouseHook = IntPtr.Zero;
        private static HookProc _kbProc;
        private static HookProc _mouseProc;

        private static readonly object _emitLock = new object();
        private static readonly HashSet<uint> _ignorePids = new HashSet<uint>();
        private static volatile bool _selectionEnabled = true;

        // Tracked modifier states (avoids stale GetAsyncKeyState inside WH_KEYBOARD_LL)
        private static bool _lCtrl = false, _rCtrl = false;
        private static bool _lShift = false, _rShift = false;
        private static bool _lAlt = false, _rAlt = false;

        // Keyboard chord state for Ctrl+Shift+Alt and Shift+Alt
        private static bool _chordFired = false;
        private static bool _shiftAltArmed = false;
        private static bool _chordDirty = false;
        private static long _lastHotkeyTicks = 0;

        // Mouse drag / double-click state
        private static bool _mouseDown = false;
        private static POINT _downPt;
        private static long _downTicks = 0;
        private static POINT _lastClickPt;
        private static long _lastClickTicks = 0;
        private static int _selectionSeq = 0;

        [STAThread]
        public static void Main(string[] args)
        {
            Console.OutputEncoding = Encoding.UTF8;
            Console.InputEncoding = Encoding.UTF8;

            foreach (var arg in args)
            {
                if (arg.StartsWith("--ignore-pid="))
                {
                    uint pid;
                    if (uint.TryParse(arg.Substring("--ignore-pid=".Length), out pid))
                    {
                        _ignorePids.Add(pid);
                    }
                }
            }

            _kbProc = KeyboardHookCallback;
            _mouseProc = MouseHookCallback;

            using (var curProcess = Process.GetCurrentProcess())
            using (var curModule = curProcess.MainModule)
            {
                IntPtr hMod = GetModuleHandle(curModule.ModuleName);
                _kbHook = SetWindowsHookEx(WH_KEYBOARD_LL, _kbProc, hMod, 0);
                _mouseHook = SetWindowsHookEx(WH_MOUSE_LL, _mouseProc, hMod, 0);
            }

            // Listen for stdin commands on a background thread
            var stdinThread = new Thread(StdinLoop) { IsBackground = true };
            stdinThread.Start();

            Emit("{\"type\":\"ready\"}");
            Application.Run();

            if (_kbHook != IntPtr.Zero) UnhookWindowsHookEx(_kbHook);
            if (_mouseHook != IntPtr.Zero) UnhookWindowsHookEx(_mouseHook);
        }

        private static void StdinLoop()
        {
            try
            {
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (line.Length == 0) continue;

                    if (line.Contains("\"enable_selection\""))
                    {
                        _selectionEnabled = line.Contains("true");
                    }
                    else if (line.Contains("\"ignore_pid\""))
                    {
                        // Format: {"cmd":"ignore_pid","pid":1234}
                        int idx = line.IndexOf("\"pid\"");
                        if (idx >= 0)
                        {
                            var digits = new StringBuilder();
                            for (int i = idx + 5; i < line.Length; i++)
                            {
                                if (char.IsDigit(line[i])) digits.Append(line[i]);
                                else if (digits.Length > 0) break;
                            }
                            uint pid;
                            if (uint.TryParse(digits.ToString(), out pid))
                            {
                                lock (_ignorePids) { _ignorePids.Add(pid); }
                            }
                        }
                    }
                    else if (line.Contains("\"replace\""))
                    {
                        // Format: {"cmd":"replace","hwnd":12345}
                        long hwndVal = 0;
                        int idx = line.IndexOf("\"hwnd\"");
                        if (idx >= 0)
                        {
                            var digits = new StringBuilder();
                            for (int i = idx + 6; i < line.Length; i++)
                            {
                                if (char.IsDigit(line[i]) || (digits.Length == 0 && line[i] == '-')) digits.Append(line[i]);
                                else if (digits.Length > 0) break;
                            }
                            long.TryParse(digits.ToString(), out hwndVal);
                        }
                        if (hwndVal != 0)
                        {
                            var targetHwnd = new IntPtr(hwndVal);
                            ThreadPool.QueueUserWorkItem(_ =>
                            {
                                SetForegroundWindow(targetHwnd);
                                Thread.Sleep(70);
                                SendCtrlKey((byte)'V');
                            });
                        }
                    }
                }
            }
            catch
            {
                // Stdin closed -> exit app
            }
            Application.Exit();
        }

        private static bool IsModifierKey(uint vk)
        {
            return vk == VK_CONTROL || vk == VK_LCONTROL || vk == VK_RCONTROL ||
                   vk == VK_SHIFT || vk == VK_LSHIFT || vk == VK_RSHIFT ||
                   vk == VK_MENU || vk == VK_LMENU || vk == VK_RMENU;
        }

        private static void UpdateModifierState(uint vk, bool down)
        {
            switch (vk)
            {
                case VK_LCONTROL: _lCtrl = down; break;
                case VK_RCONTROL: _rCtrl = down; break;
                case VK_CONTROL:  _lCtrl = down; break;
                case VK_LSHIFT:   _lShift = down; break;
                case VK_RSHIFT:   _rShift = down; break;
                case VK_SHIFT:    _lShift = down; break;
                case VK_LMENU:    _lAlt = down; break;
                case VK_RMENU:    _rAlt = down; break;
                case VK_MENU:     _lAlt = down; break;
            }
        }

        private static IntPtr KeyboardHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                int msg = wParam.ToInt32();
                var kb = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
                uint vk = kb.vkCode;

                bool isKeyDown = (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN);
                bool isKeyUp = (msg == WM_KEYUP || msg == WM_SYSKEYUP);

                if (isKeyDown)
                {
                    if (IsModifierKey(vk))
                    {
                        UpdateModifierState(vk, true);
                        bool ctrl = _lCtrl || _rCtrl;
                        bool shift = _lShift || _rShift;
                        bool alt = _lAlt || _rAlt;

                        if (ctrl && shift && alt && !_chordDirty && !_chordFired)
                        {
                            _chordFired = true;
                            _shiftAltArmed = false;
                            long now = Environment.TickCount;
                            if (now - _lastHotkeyTicks > 400)
                            {
                                _lastHotkeyTicks = now;
                                ThreadPool.QueueUserWorkItem(_ => Emit("{\"type\":\"hotkey\",\"combo\":\"ctrl+shift+alt\"}"));
                            }
                        }
                        else if (!ctrl && shift && alt && !_chordDirty && !_chordFired)
                        {
                            _shiftAltArmed = true;
                        }
                    }
                    else
                    {
                        _chordDirty = true;
                        _shiftAltArmed = false;
                    }
                }
                else if (isKeyUp)
                {
                    if (IsModifierKey(vk))
                    {
                        if (_shiftAltArmed && !_chordDirty && !_chordFired)
                        {
                            long now = Environment.TickCount;
                            if (now - _lastHotkeyTicks > 400)
                            {
                                _lastHotkeyTicks = now;
                                ThreadPool.QueueUserWorkItem(_ => Emit("{\"type\":\"replace_hotkey\",\"combo\":\"shift+alt\"}"));
                            }
                        }
                        _shiftAltArmed = false;

                        UpdateModifierState(vk, false);
                        bool anyMod = _lCtrl || _rCtrl || _lShift || _rShift || _lAlt || _rAlt;
                        if (!anyMod)
                        {
                            _chordDirty = false;
                            _chordFired = false;
                        }
                    }
                }
            }

            return CallNextHookEx(_kbHook, nCode, wParam, lParam);
        }

        private static bool IsIgnoredWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return false;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            lock (_ignorePids)
            {
                return _ignorePids.Contains(pid);
            }
        }

        private static IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0)
            {
                int msg = wParam.ToInt32();
                var ms = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));

                if (msg == WM_LBUTTONDOWN)
                {
                    _mouseDown = true;
                    _downPt = ms.pt;
                    _downTicks = Environment.TickCount;

                    var ptCopy = ms.pt;
                    ThreadPool.QueueUserWorkItem(_ =>
                    {
                        IntPtr hit = WindowFromPoint(ptCopy);
                        IntPtr root = GetAncestor(hit, GA_ROOT);
                        if (!IsIgnoredWindow(root) && !IsIgnoredWindow(hit))
                        {
                            Emit("{\"type\":\"outside_click\",\"x\":" + ptCopy.x + ",\"y\":" + ptCopy.y + "}");
                        }
                    });
                }
                else if (msg == WM_LBUTTONUP && _mouseDown)
                {
                    _mouseDown = false;
                    if (_selectionEnabled)
                    {
                        long now = Environment.TickCount;
                        int dx = Math.Abs(ms.pt.x - _downPt.x);
                        int dy = Math.Abs(ms.pt.y - _downPt.y);
                        bool isDrag = (dx >= 8 || dy >= 8);

                        int clickDx = Math.Abs(ms.pt.x - _lastClickPt.x);
                        int clickDy = Math.Abs(ms.pt.y - _lastClickPt.y);
                        bool isDoubleClick = (!isDrag && (now - _lastClickTicks) < 480 && clickDx <= 6 && clickDy <= 6);

                        _lastClickPt = ms.pt;
                        _lastClickTicks = now;

                        if (isDrag || isDoubleClick)
                        {
                            int seq = Interlocked.Increment(ref _selectionSeq);
                            var upPt = ms.pt;
                            ThreadPool.QueueUserWorkItem(_ => HandlePotentialSelection(seq, upPt));
                        }
                    }
                }
            }

            return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
        }

        private static void HandlePotentialSelection(int seq, POINT pt)
        {
            try
            {
                Thread.Sleep(90);
                if (seq != Volatile.Read(ref _selectionSeq)) return;

                IntPtr fg = GetForegroundWindow();
                if (fg == IntPtr.Zero || IsIgnoredWindow(fg)) return;

                IntPtr hit = WindowFromPoint(pt);
                if (IsIgnoredWindow(hit) || IsIgnoredWindow(GetAncestor(hit, GA_ROOT))) return;

                // 1. Try non-intrusive Windows UI Automation TextPattern
                string text = TryGetUiaSelection();

                // 2. Fallback to safe clipboard probe if UIA didn't yield text
                if (string.IsNullOrWhiteSpace(text))
                {
                    text = TryGetClipboardProbe();
                }

                if (string.IsNullOrWhiteSpace(text)) return;
                text = text.Trim();
                if (text.Length < 2 || text.Length > 15000) return;

                // Anchor right at the first letter / top-left of the focused textbox if available
                POINT anchor = TryGetTextboxFirstLetterAnchor(pt);

                string json = "{\"type\":\"selection\",\"text\":" + JsonEscape(text) +
                              ",\"x\":" + anchor.x + ",\"y\":" + anchor.y +
                              ",\"hwnd\":" + fg.ToInt64() + "}";
                Emit(json);
            }
            catch
            {
                // Ignore transient automation/clipboard errors
            }
        }

        private static POINT TryGetTextboxFirstLetterAnchor(POINT fallback)
        {
            try
            {
                var focused = AutomationElement.FocusedElement;
                if (focused != null)
                {
                    object patternObj;
                    if (focused.TryGetCurrentPattern(TextPattern.Pattern, out patternObj))
                    {
                        var tp = (TextPattern)patternObj;
                        var docRects = tp.DocumentRange != null ? tp.DocumentRange.GetBoundingRectangles() : null;
                        if (docRects != null && docRects.Length > 0 && !docRects[0].IsEmpty)
                        {
                            return new POINT { x = (int)Math.Round(docRects[0].Left), y = (int)Math.Round(docRects[0].Top) };
                        }
                        var sel = tp.GetSelection();
                        if (sel != null && sel.Length > 0)
                        {
                            var selRects = sel[0].GetBoundingRectangles();
                            if (selRects != null && selRects.Length > 0 && !selRects[0].IsEmpty)
                            {
                                return new POINT { x = (int)Math.Round(selRects[0].Left), y = (int)Math.Round(selRects[0].Top) };
                            }
                        }
                    }

                    var box = focused.Current.BoundingRectangle;
                    if (!box.IsEmpty && box.Width > 0 && box.Height > 0 && box.Height <= 220 &&
                        !double.IsInfinity(box.Left) && !double.IsInfinity(box.Top))
                    {
                        return new POINT { x = (int)Math.Round(box.Left), y = (int)Math.Round(box.Top) };
                    }
                }
            }
            catch
            {
                // Fallback to cursor coordinates
            }
            return fallback;
        }

        private static string TryGetUiaSelection()
        {
            try
            {
                var focused = AutomationElement.FocusedElement;
                if (focused == null) return null;

                object patternObj;
                if (focused.TryGetCurrentPattern(TextPattern.Pattern, out patternObj))
                {
                    var textPattern = (TextPattern)patternObj;
                    var ranges = textPattern.GetSelection();
                    if (ranges != null && ranges.Length > 0)
                    {
                        var sb = new StringBuilder();
                        foreach (var r in ranges)
                        {
                            sb.Append(r.GetText(15000));
                        }
                        return sb.ToString();
                    }
                }
            }
            catch
            {
                // Some apps throw COMException on UIA
            }
            return null;
        }

        private static string TryGetClipboardProbe()
        {
            string result = null;
            var staThread = new Thread(() =>
            {
                string prevText = null;
                bool hadText = false;
                for (int attempt = 0; attempt < 4; attempt++)
                {
                    try
                    {
                        if (Clipboard.ContainsText())
                        {
                            hadText = true;
                            prevText = Clipboard.GetText();
                        }
                        break;
                    }
                    catch
                    {
                        Thread.Sleep(25);
                    }
                }

                uint seqBefore = GetClipboardSequenceNumber();
                SendCtrlKey((byte)'C');

                // Poll up to ~350ms for apps like PowerPoint/Word that populate the clipboard asynchronously
                for (int i = 0; i < 10; i++)
                {
                    Thread.Sleep(35);
                    if (GetClipboardSequenceNumber() == seqBefore) continue;
                    try
                    {
                        if (Clipboard.ContainsText())
                        {
                            result = Clipboard.GetText();
                            break;
                        }
                    }
                    catch
                    {
                        // Clipboard briefly locked by source app; retry next tick
                    }
                }

                // Restore previous clipboard content if we changed it
                if (GetClipboardSequenceNumber() != seqBefore)
                {
                    for (int attempt = 0; attempt < 4; attempt++)
                    {
                        try
                        {
                            if (hadText && prevText != null)
                            {
                                Clipboard.SetText(prevText);
                            }
                            else if (!hadText)
                            {
                                Clipboard.Clear();
                            }
                            break;
                        }
                        catch
                        {
                            Thread.Sleep(25);
                        }
                    }
                }
            });
            staThread.SetApartmentState(ApartmentState.STA);
            staThread.Start();
            staThread.Join(1000);
            return result;
        }

        private static void SendCtrlKey(byte vk)
        {
            const byte VK_CTRL = 0x11;
            byte ctrlScan = (byte)MapVirtualKey(VK_CTRL, 0);
            byte keyScan = (byte)MapVirtualKey(vk, 0);
            keybd_event(VK_CTRL, ctrlScan, 0, UIntPtr.Zero);
            keybd_event(vk, keyScan, 0, UIntPtr.Zero);
            Thread.Sleep(20);
            keybd_event(vk, keyScan, KEYEVENTF_KEYUP, UIntPtr.Zero);
            keybd_event(VK_CTRL, ctrlScan, KEYEVENTF_KEYUP, UIntPtr.Zero);
        }

        private static void Emit(string json)
        {
            lock (_emitLock)
            {
                Console.WriteLine(json);
                Console.Out.Flush();
            }
        }

        private static string JsonEscape(string s)
        {
            var sb = new StringBuilder(s.Length + 16);
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < ' ')
                        {
                            sb.AppendFormat("\\u{0:X4}", (int)c);
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }
    }
}

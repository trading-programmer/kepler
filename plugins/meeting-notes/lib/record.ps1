# The meeting recorder: the system's sound (WASAPI loopback of the playback device) and the microphone, each to its own
# 16-bit mono WAV in -Out (system.wav, mic.wav), both on one clock. No install: C# through Add-Type, compiled once per
# version of it into -Cache (csc.exe on a PC that pages in a call took longer than the start may take).
# Prints JSON lines: {"phase":…} as it gets ready (launched, loaded), {"started":…} once both devices are open (or
# failed), {"level":…} every 5 s, {"done":…} at the end.
# Stops on a line on stdin, or when stdin closes (Kepler gone): the files are finished either way.
# -Role 2 records the communications devices (a headset in a call), 0 the default devices.
param([Parameter(Mandatory = $true)][string]$Out, [int]$Role = 2, [string]$Cache)
$ErrorActionPreference = "Stop"

$code = @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace KeplerMeetingRec {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCo {}

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    int OpenPropertyStore(int access, out IPropertyStore props);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetState(out int state);
  }

  [StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid FormatId; public int PropertyId; }
  [StructLayout(LayoutKind.Explicit, Size = 24)] struct PropVariant { [FieldOffset(0)] public ushort Type; [FieldOffset(8)] public IntPtr Value; }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out int count);
    int GetAt(int index, out PropertyKey key);
    int GetValue(ref PropertyKey key, out PropVariant value);
  }

  [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioClient {
    int Initialize(int shareMode, int streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
    int GetBufferSize(out uint frames);
    int GetStreamLatency(out long latency);
    int GetCurrentPadding(out uint padding);
    int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
    int GetMixFormat(out IntPtr format);
    int GetDevicePeriod(out long def, out long min);
    int Start();
    int Stop();
    int Reset();
    int SetEventHandle(IntPtr h);
    int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
  }

  [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioCaptureClient {
    int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
    int ReleaseBuffer(uint frames);
    int GetNextPacketSize(out uint frames);
  }

  public class Track {
    public string Name, Path, DeviceId, DeviceName, Format, Error;
    public int InRate, OutRate, Channels;
    public long Frames, Padded, Packets;
    public long Start100ns;
    public volatile bool Ready;
    double sumSq; long levelN; readonly object gate = new object();
    readonly int flow, role; readonly bool loopback;
    // Down to 16 kHz where the device's rate is a multiple of it (48 kHz: every third sample after a low-pass).
    double[] taps, delay; int factor = 1, tapPos, phase;

    public Track(string name, string path, int flow, int role, bool loopback) {
      Name = name; Path = path; this.flow = flow; this.role = role; this.loopback = loopback;
    }

    static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }

    // The endpoint's name as Windows shows it ("Headset (Jabra …)"), from its property store: well under a second, where
    // asking PnP through WMI took 7-8 s and, on a PC that pages in a call, longer than the start may take.
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant v);
    static string FriendlyName(IMMDevice dev) {
      try { return ReadFriendlyName(dev); } catch { return null; } // only shown: the id stands in, the recording goes on
    }
    static string ReadFriendlyName(IMMDevice dev) {
      IPropertyStore props; Check(dev.OpenPropertyStore(0, out props));
      var key = new PropertyKey { FormatId = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), PropertyId = 14 };
      PropVariant v; Check(props.GetValue(ref key, out v));
      try { return v.Type == 31 ? Marshal.PtrToStringUni(v.Value) : null; } finally { PropVariantClear(ref v); }
    }

    public static long Now100ns() { return (long)(global::System.Diagnostics.Stopwatch.GetTimestamp() * (10000000.0 / global::System.Diagnostics.Stopwatch.Frequency)); }

    public double TakeRmsDb() {
      lock (gate) {
        double rms = levelN > 0 ? Math.Sqrt(sumSq / levelN) : 0; sumSq = 0; levelN = 0;
        return rms > 0 ? Math.Round(20 * Math.Log10(rms), 1) : -120;
      }
    }

    // A windowed-sinc low-pass (Blackman) at 0.45 of the output rate.
    void Design() {
      factor = InRate % 16000 == 0 ? InRate / 16000 : 1;
      OutRate = InRate / factor;
      if (factor == 1) return;
      int n = 95, m = n / 2; double fc = 0.45 * OutRate / InRate, sum = 0;
      taps = new double[n]; delay = new double[n];
      for (int i = 0; i < n; i++) {
        double x = i - m, s = x == 0 ? 2 * fc : Math.Sin(2 * Math.PI * fc * x) / (Math.PI * x);
        double w = 0.42 - 0.5 * Math.Cos(2 * Math.PI * i / (n - 1)) + 0.08 * Math.Cos(4 * Math.PI * i / (n - 1));
        taps[i] = s * w; sum += taps[i];
      }
      for (int i = 0; i < n; i++) taps[i] /= sum;
    }

    void Put(BinaryWriter w, double v) {
      if (factor > 1) {
        delay[tapPos] = v; tapPos = (tapPos + 1) % delay.Length;
        if (++phase < factor) return;
        phase = 0; double y = 0;
        for (int k = 0; k < taps.Length; k++) y += taps[k] * delay[(tapPos + k) % delay.Length];
        v = y;
      }
      if (v > 1) v = 1; else if (v < -1) v = -1;
      w.Write((short)Math.Round(v * 32767));
      Frames++;
    }

    // Both tracks on one clock: a packet's samples belong at (its time - the recording's start); what is missing before
    // it (the device opening late, the loopback sending nothing while nothing plays) becomes silence.
    void Pad(BinaryWriter w, long at100ns) {
      long gap = (long)((at100ns - Start100ns) * (double)OutRate / 10000000.0) - Frames;
      if (gap <= OutRate / 50) return;
      for (long i = 0; i < gap; i++) w.Write((short)0);
      Frames += gap; Padded += gap;
    }

    static void Header(BinaryWriter w, int rate, uint dataBytes) {
      w.Write(new char[] { 'R', 'I', 'F', 'F' }); w.Write(36 + dataBytes);
      w.Write(new char[] { 'W', 'A', 'V', 'E', 'f', 'm', 't', ' ' }); w.Write(16); w.Write((short)1); w.Write((short)1);
      w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
      w.Write(new char[] { 'd', 'a', 't', 'a' }); w.Write(dataBytes);
    }

    public void Run(WaitHandle stop) {
      IntPtr fmt = IntPtr.Zero;
      try {
        var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCo();
        IMMDevice dev; Check(en.GetDefaultAudioEndpoint(flow, role, out dev));
        string id; Check(dev.GetId(out id)); DeviceId = id; DeviceName = FriendlyName(dev);
        Guid iid = typeof(IAudioClient).GUID; object o; Check(dev.Activate(ref iid, 23, IntPtr.Zero, out o));
        var ac = (IAudioClient)o;
        Check(ac.GetMixFormat(out fmt));
        int tag = (ushort)Marshal.ReadInt16(fmt, 0); Channels = Marshal.ReadInt16(fmt, 2); InRate = Marshal.ReadInt32(fmt, 4);
        int align = Marshal.ReadInt16(fmt, 12), bits = Marshal.ReadInt16(fmt, 14), bytes = bits / 8;
        bool isFloat = tag == 3 || (tag == 0xFFFE && Marshal.ReadInt32(fmt, 24) == 3);
        Design();
        Format = string.Format("{0} Hz, {1} ch, {2}-bit {3} -> {4} Hz mono", InRate, Channels, bits, isFloat ? "float" : "PCM", OutRate);
        Check(ac.Initialize(0, loopback ? 0x20000 : 0, 10000000, 0, fmt, IntPtr.Zero));
        Guid ciid = typeof(IAudioCaptureClient).GUID; object co; Check(ac.GetService(ref ciid, out co));
        var cc = (IAudioCaptureClient)co;
        byte[] buf = new byte[0];
        using (var fs = new FileStream(Path, FileMode.Create)) using (var w = new BinaryWriter(fs)) {
          Header(w, OutRate, 0);
          Check(ac.Start());
          Ready = true;
          while (!stop.WaitOne(10)) {
            uint n; Check(cc.GetNextPacketSize(out n));
            while (n > 0) {
              IntPtr data; uint frames, flags; ulong pos, qpc;
              Check(cc.GetBuffer(out data, out frames, out flags, out pos, out qpc));
              Packets++;
              Pad(w, (long)qpc);
              bool silent = (flags & 2) != 0;
              int len = (int)frames * align;
              if (!silent) { if (buf.Length < len) buf = new byte[len]; Marshal.Copy(data, buf, 0, len); }
              double sq = 0;
              for (int f = 0; f < frames; f++) {
                double v = 0;
                if (!silent) {
                  for (int c = 0; c < Channels; c++) {
                    int off = f * align + c * bytes;
                    if (isFloat) v += BitConverter.ToSingle(buf, off);
                    else if (bits == 16) v += BitConverter.ToInt16(buf, off) / 32768.0;
                    else if (bits == 32) v += BitConverter.ToInt32(buf, off) / 2147483648.0;
                    else v += ((buf[off] << 8 | buf[off + 1] << 16 | buf[off + 2] << 24) >> 8) / 8388608.0;
                  }
                  v /= Channels;
                }
                sq += v * v;
                Put(w, v);
              }
              lock (gate) { sumSq += sq; levelN += frames; }
              Check(cc.ReleaseBuffer(frames));
              Check(cc.GetNextPacketSize(out n));
            }
          }
          ac.Stop();
          Pad(w, Now100ns());
          fs.Seek(0, SeekOrigin.Begin);
          Header(w, OutRate, (uint)(Frames * 2));
        }
      } catch (Exception e) {
        Error = e.Message;
      } finally {
        if (fmt != IntPtr.Zero) Marshal.FreeCoTaskMem(fmt);
      }
    }
  }

  public class Recorder {
    public Track System, Mic;
    readonly ManualResetEvent stop = new ManualResetEvent(false);
    Thread[] threads;
    public Recorder(string dir, int role) {
      System = new Track("system", global::System.IO.Path.Combine(dir, "system.wav"), 0, role, true);
      Mic = new Track("mic", global::System.IO.Path.Combine(dir, "mic.wav"), 1, role, false);
    }
    public void Start() {
      var s = System; var m = Mic; var h = stop;
      s.Start100ns = m.Start100ns = Track.Now100ns();
      threads = new Thread[] { new Thread(() => s.Run(h)), new Thread(() => m.Run(h)) };
      foreach (var t in threads) { t.IsBackground = true; t.Start(); }
    }
    public bool Settled() { return (System.Ready || System.Error != null) && (Mic.Ready || Mic.Error != null); }
    public void Stop() { stop.Set(); foreach (var t in threads) t.Join(); }
  }

  // A line from stdin, read on a thread of its own (.NET Framework's ReadLineAsync on the console blocks).
  public static class Stdin {
    public static global::System.Threading.Tasks.Task<string> Line() { return global::System.Threading.Tasks.Task.Run(() => Console.In.ReadLine()); }
  }
}
"@

function Write-Line($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush() }

# The recorder's types: from the DLL this version of the code was compiled to, else compiled now and kept there.
function Import-Recorder {
  if (-not $Cache) { Add-Type -TypeDefinition $code -Language CSharp; return }
  $sha = [Security.Cryptography.SHA256]::Create()
  $hash = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($code))[0..7] | ForEach-Object { $_.ToString("x2") })
  $dll = Join-Path $Cache "record-$hash.dll"
  if (Test-Path $dll) { Add-Type -Path $dll; return }
  New-Item -ItemType Directory -Force $Cache | Out-Null
  $tmp = Join-Path $Cache "record-$hash.$PID.dll"
  Add-Type -TypeDefinition $code -Language CSharp -OutputAssembly $tmp -OutputType Library
  Move-Item -Force $tmp $dll
  Get-ChildItem $Cache -Filter "record-*.dll" | Where-Object { $_.Name -ne "record-$hash.dll" } | Remove-Item -ErrorAction SilentlyContinue # an older version's
  if (-not ([Management.Automation.PSTypeName]"KeplerMeetingRec.Recorder").Type) { Add-Type -Path $dll }
}
function Get-TrackInfo($t) { @{ device = $(if ($t.DeviceName) { $t.DeviceName } else { $t.DeviceId }); format = $t.Format; error = $t.Error } }

try {
  Write-Line @{ phase = "launched" }
  Import-Recorder
  Write-Line @{ phase = "loaded" }
  New-Item -ItemType Directory -Force $Out | Out-Null
  $rec = New-Object KeplerMeetingRec.Recorder($Out, $Role)
  $rec.Start()

  $wait = [Diagnostics.Stopwatch]::StartNew()
  while (-not $rec.Settled() -and $wait.Elapsed.TotalSeconds -lt 15) { Start-Sleep -Milliseconds 100 }
  Write-Line @{ started = @{ system = (Get-TrackInfo $rec.System); mic = (Get-TrackInfo $rec.Mic) } }

  $line = [KeplerMeetingRec.Stdin]::Line()
  while (-not $line.Wait(5000)) {
    Write-Line @{ level = @{ system = $rec.System.TakeRmsDb(); mic = $rec.Mic.TakeRmsDb() } }
  }
  $rec.Stop()
  $done = @{}
  foreach ($t in $rec.System, $rec.Mic) {
    $done[$t.Name] = @{ device = $(if ($t.DeviceName) { $t.DeviceName } else { $t.DeviceId }); seconds = $(if ($t.OutRate) { [math]::Round($t.Frames / $t.OutRate, 1) } else { 0 }); padded = $(if ($t.OutRate) { [math]::Round($t.Padded / $t.OutRate, 1) } else { 0 }); packets = $t.Packets; error = $t.Error }
  }
  Write-Line @{ done = $done }
} catch {
  Write-Line @{ done = @{ error = $_.Exception.Message } }
  exit 1
}

using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

public static class InstalledWorkerdWindows
{
    private const uint QueryLimitedInformation = 0x1000;
    private const uint Synchronize = 0x100000;
    private const uint ReadAttributes = 0x80;
    private const uint GenericRead = 0x80000000;
    private const uint OpenExisting = 3;
    private const uint ShareReadWrite = 3;
    private const uint ShareReadWriteDelete = 7;
    private const uint BackupSemantics = 0x02000000;
    private const uint OpenReparsePoint = 0x00200000;
    private const int FileIdInfo = 18;
    private const uint InvalidAttributes = 0xffffffff;
    private const uint WaitObject = 0;
    private const uint WaitTimeout = 258;

    [StructLayout(LayoutKind.Sequential)]
    private struct FileIdentity
    {
        public ulong VolumeSerialNumber;
        public ulong FileIdLow;
        public ulong FileIdHigh;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(
        SafeProcessHandle process, out ulong creation, out ulong exit, out ulong kernel, out ulong user);

    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageNameW(
        SafeProcessHandle process, uint flags, StringBuilder path, ref uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeProcessHandle process, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(SafeProcessHandle process, out uint exitCode);

    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFileAttributesW(string path);

    [DllImport("shell32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CommandLineToArgvW(string command, out int count);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(
        string path, uint access, uint share, IntPtr security, uint disposition, uint flags,
        IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(
        SafeFileHandle file, int informationClass, out FileIdentity identity, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AttachConsole(uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeConsole();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint GetConsoleProcessList([Out] uint[] members, uint capacity);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetConsoleMode(SafeFileHandle input, out uint mode);

    private static Win32Exception Failure(string action)
    {
        int error = Marshal.GetLastWin32Error();
        return new Win32Exception(error, action + " (Win32 " + error + ")");
    }

    public static Task<string> ReadControlLine(Stream input)
    {
        return Task.Run(() =>
        {
            var line = new byte[16];
            for (int length = 0; length < line.Length; length++)
            {
                int next = input.ReadByte();
                if (next == -1 && length == 0)
                    return null;
                if (next == '\n')
                {
                    int end = length > 0 && line[length - 1] == '\r' ? length - 1 : length;
                    return Encoding.ASCII.GetString(line, 0, end);
                }
                if (next != '\r' && (next < 32 || next > 126))
                    throw new InvalidDataException("Incomplete or non-ASCII observer control line");

                line[length] = (byte)next;
            }

            throw new InvalidDataException("Observer control line exceeded sixteen bytes");
        });
    }

    public static SafeProcessHandle OpenOriginal(uint pid)
    {
        var handle = OpenProcess(QueryLimitedInformation | Synchronize, false, pid);
        if (!handle.IsInvalid)
            return handle;

        var failure = Failure("Could not open the selected original process");
        handle.Dispose();
        throw failure;
    }

    public static ulong Creation(SafeProcessHandle handle)
    {
        if (!GetProcessTimes(handle, out ulong creation, out _, out _, out _))
            throw Failure("Could not read the retained process creation time");

        return creation;
    }

    public static bool Exited(SafeProcessHandle handle, uint milliseconds)
    {
        switch (WaitForSingleObject(handle, milliseconds))
        {
            case WaitObject:
                return true;
            case WaitTimeout:
                return false;
            default:
                throw Failure("Could not wait on the retained process");
        }
    }

    public static uint ExitCode(SafeProcessHandle handle)
    {
        if (!GetExitCodeProcess(handle, out uint code))
            throw Failure("Could not read the retained process exit status");

        return code;
    }

    public static bool PathAbsent(string path)
    {
        if (GetFileAttributesW(path) != InvalidAttributes)
            return false;

        int error = Marshal.GetLastWin32Error();
        if (error == 2 || error == 3)
            return true;

        throw new Win32Exception(error, "Could not establish original stage absence");
    }

    public static string Image(SafeProcessHandle handle)
    {
        var path = new StringBuilder(32768);
        uint size = (uint)path.Capacity;
        if (!QueryFullProcessImageNameW(handle, 0, path, ref size))
            throw Failure("Could not read the retained process image path");

        return path.ToString();
    }

    public static string[] Arguments(string commandLine)
    {
        if (String.IsNullOrWhiteSpace(commandLine))
            throw new ArgumentException("The process command line is missing");

        IntPtr argv = CommandLineToArgvW(commandLine, out int count);
        if (argv == IntPtr.Zero)
            throw Failure("Could not parse the selected process command line");

        try
        {
            if (count < 1 || count > 16)
                throw new InvalidDataException("Unexpected installed preview argument count");

            var arguments = new string[count];
            for (int index = 0; index < count; index++)
                arguments[index] = Marshal.PtrToStringUni(
                    Marshal.ReadIntPtr(argv, index * IntPtr.Size));

            return arguments;
        }
        finally
        {
            LocalFree(argv);
        }
    }

    public static string Identity(string path)
    {
        using var file = CreateFileW(path, ReadAttributes, ShareReadWriteDelete, IntPtr.Zero,
            OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero);

        if (file.IsInvalid)
            throw Failure("Could not open the selected stage member");

        if (!GetFileInformationByHandleEx(file, FileIdInfo, out var identity,
            (uint)Marshal.SizeOf<FileIdentity>()))
            throw Failure("Could not read the selected stage member identity");

        return $"{identity.VolumeSerialNumber:x16}:{identity.FileIdLow:x16}{identity.FileIdHigh:x16}";
    }

    public static uint ConsoleMode(uint cliPid, uint observerPid)
    {
        if (!FreeConsole())
            throw Failure("The observer could not detach from its inherited console");
        if (!AttachConsole(cliPid))
            throw Failure("Could not attach the observer to the exact CLI console");

        Exception original = null;

        try
        {
            var members = new uint[64];
            uint count = GetConsoleProcessList(members, (uint)members.Length);
            if (count != 2 ||
                !((members[0] == cliPid && members[1] == observerPid) ||
                  (members[1] == cliPid && members[0] == observerPid)))
                throw new InvalidDataException("The original CLI does not own an isolated console");

            using var input = CreateFileW("CONIN$", GenericRead, ShareReadWrite, IntPtr.Zero,
                OpenExisting, 0, IntPtr.Zero);

            if (input.IsInvalid || !GetConsoleMode(input, out var mode))
                throw Failure("Could not read the exact CLI console input mode");
            if ((mode & 1) == 0)
                throw new InvalidDataException("The CLI console does not process Ctrl+C");

            return mode;
        }
        catch (Exception error)
        {
            original = error;
            throw;
        }
        finally
        {
            if (!FreeConsole())
            {
                var detach = Failure("The observer could not detach before shutdown input");
                if (original != null)
                    throw new AggregateException(original, detach);

                throw detach;
            }
        }
    }
}

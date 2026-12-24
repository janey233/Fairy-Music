#pragma once

#include <afxmt.h>
#include "WinampSettingsDlg.h"
#include <mutex>

/**************************************************************************************************
Defines
**************************************************************************************************/
// extended info structure
struct extendedFileInfoStruct
{
    char * pFilename;
    char * pMetaData;
    char * pReturn;
    int nReturnBytes;
};

/**************************************************************************************************
CAPEWinampPlugin
**************************************************************************************************/
class CAPEWinampPlugin
{
public:
    static int Play(char * pFilename);
    static void Stop();
    static int GetFileLength();
    static int GetOutputTime();
    static void SetOutputTime(int nNewPositionMS);
    static int ShowFileInformationDialog(char * pFilename, HWND hwnd);
    static void GetFileInformation(char * pFilename, char * pTitle, int * pLengthMS);
    static void ShowConfigurationDialog(HWND hwndParent);
    static void ShowAboutDialog(HWND hwndParent);
    static void SetVolume(int volume);
    static void Pause();
    static void Unpause();
    static int IsPaused();
    static void SetPan(int pan);
    static void InitializePlugin();
    static void UninitializePlugin();
    static int IsOurFile(char * pFilename);

    static int winampGetExtendedFileInfo(extendedFileInfoStruct & Info);
    static int winampSetExtendedFileInfo(const char * filename, const char * metadata, char * val);
    static int winampWriteExtendedFileInfo(void);

protected:
    static DWORD WINAPI __stdcall DecodeThread(void * pbKillSwitch);
    static BOOL CheckBufferForSilence(void * pBuffer, const APE::uint32 nSamples);
    static long ScaleBuffer(APE::IAPEDecompress * pAPEDecompress, unsigned char * pBuffer, long nBlocks);
    static long ScaleFloatBuffer(APE::IAPEDecompress * pAPEDecompress, unsigned char * pBuffer, long nBlocks);
    static void BuildDescriptionStringFromFilename(CString & strBuffer, const APE::str_utfn * pFilename);
    static void BuildDescriptionString(CString & strBuffer, APE::IAPETag * pAPETag, const APE::str_utfn * pFilename);
    static CWinampSettingsDlg * GetSettings();
    static void KillMediaTimer();
    static void CALLBACK TimerProc(void *, BOOLEAN);
    static void UnloadFileAfterDelay();

    // use ugly statics since Winamp is built around global variables
    static HANDLE s_hTimer;
    static CString s_strFilenameExtendedInfo;
    static APE::CSmartPtr<APE::IAPEDecompress> s_spAPEDecompressExtendedFileInfo;
    static APE::CSmartPtr<APE::IAPEDecompress> s_spAPEDecompressPlay;
    static APE::CSmartPtr<TCHAR> s_spCurrentFilename;          // the name of the currently playing file
    static int s_nDecodePositionMS;                            // the current decoding position, in milliseconds
    static int s_nPaused;                                      // paused
    static int s_nSeekNeeded;                                  // if != -1, it's the point (ms) to seek to
    static int s_nKillDecodeThread;                            // the kill switch for the decode thread
    static HANDLE s_hDecodeThread;                             // the handle to the decode thread
    static long s_nScaledBitsPerSample;
    static long s_nScaledBytesPerSample;
    static double s_dLengthMS;
    static CWinampSettingsDlg s_WinampSettingsDlg;
    static std::mutex s_Lock;
};

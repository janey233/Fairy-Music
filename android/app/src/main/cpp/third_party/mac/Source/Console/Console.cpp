/**************************************************************************************************
MAC Console Frontend (MAC.exe)

Pretty simple and straightforward console front end.
**************************************************************************************************/
#include "Console.h"
#include <cstdio>
#include "GlobalFunctions.h"
#include "MACLib.h"
#include "APETag.h"
#include "APEInfo.h"
#include "CharacterHelper.h"
#include "APETicks.h"
#ifdef PLATFORM_WINDOWS
    #include <io.h>
    #include <fcntl.h>
#endif
using namespace APE;

// defines
#define APE_MODE_COMPRESS               (0)
#define APE_MODE_DECOMPRESS             (1)
#define APE_MODE_VERIFY                 (2)
#define APE_MODE_CONVERT                (3)
#define APE_MODE_TAG                    (4)
#define APE_MODE_VERIFY_FULL            (5)
#define APE_MODE_REMOVE_TAG             (6)
#define APE_MODE_CONVERT_TAG_TO_LEGACY  (7)
#define APE_MODE_TAG_DUMP               (8)
#define APE_MODE_UNDEFINED              (-1)

/**************************************************************************************************
Check a file for existence
**************************************************************************************************/
static bool FileExists(const str_utfn * pFilename)
{
    if (pFilename == APE_NULL)
        return false;
    if (0 == wcscmp(pFilename, L"-")  ||  0 == wcscmp(pFilename, L"/dev/stdin"))
        return true;

#ifdef PLATFORM_WINDOWS
    bool bFound = false;
    WIN32_FIND_DATA WFD;
#ifdef UNICODE
    HANDLE hFind = FindFirstFile(pFilename, &WFD);
#else
    CSmartPtr<char> spFilename(CAPECharacterHelper::GetANSIFromUTFN(pFilename), true);
    HANDLE hFind = FindFirstFile(spFilename, &WFD);
#endif
    if (hFind != INVALID_HANDLE_VALUE)
    {
        bFound = true;
        FindClose(hFind);
    }

    return bFound;
#else
    CSmartPtr<char> spFilenameUTF8((char *) CAPECharacterHelper::GetUTF8FromUTFN(pFilename), true);

    struct stat b;

    if (stat(spFilenameUTF8, &b) != 0)
        return false;

    if (!S_ISREG(b.st_mode))
        return false;

    return true;
#endif
}

/**************************************************************************************************
Data holder for the arguments so we always have the argument count
**************************************************************************************************/
class CArguments
{
public:
#ifndef PLATFORM_WINDOWS
    CArguments(int argc, char ** argv) :
        m_argv(argv),
        m_argc(argc)
#else
    CArguments(int argc, TCHAR ** argv) :
        m_argv(argv),
        m_argc(argc)
#endif
    {
    }

    // data
#ifndef PLATFORM_WINDOWS
    char ** m_argv;
#else
    TCHAR ** m_argv;
#endif
    int m_argc;

    /**************************************************************************************************
    Get an argument
    **************************************************************************************************/
    void GetArgument(int nArgument, APE::CSmartPtr<APE::str_utfn> & rspString) const
    {
        if ((nArgument >= 0) && (nArgument < m_argc))
        {
            #ifdef PLATFORM_WINDOWS
                #ifdef _UNICODE
                    // make a copy of the string
                    //rspString.Assign(new APE::str_utfn [wcslen(m_argv[nArgument]) + 1], true);
                    //wcscpy_s(rspString, wcslen(m_argv[nArgument]) + 1, m_argv[nArgument]);

                    // simply return the string from the buffer and tell the pointer not to delete
                    rspString.Assign(m_argv[nArgument], true, false);
                #else
                    // convert from ANSI
                    rspString.Assign(CAPECharacterHelper::GetUTFNFromANSI(m_argv[nArgument]), true);
                #endif
            #else
                // convert from UTF-8
                rspString.Assign(CAPECharacterHelper::GetUTFNFromUTF8((str_utf8 *) m_argv[nArgument]), true);
            #endif
        }
        else
        {
            // undefined so we'll just return NULL
            rspString.Delete();
        }
    }

    /**************************************************************************************************
    Get arguments
    **************************************************************************************************/
    void GetOptions(int & rnMode, int & rnCompressionLevel, int & rnThreads, bool & rbReadFullInput, APE::CSmartPtr<APE::str_utfn> & rspTagSwitch, APE::CSmartPtr<APE::str_utfn> & rspInputFilename, APE::CSmartPtr<APE::str_utfn> & rspOutputFilename) const
    {
        // defaults (these are already set by the caller, but just here for good form)
        rnMode = APE_MODE_UNDEFINED;
        rnCompressionLevel = APE_COMPRESSION_LEVEL_NORMAL;
        rnThreads = 1;
        rbReadFullInput = false;
        rspTagSwitch.Delete();
        rspInputFilename.Delete();
        rspOutputFilename.Delete();

        // load
        for (int z = 1; ; z++)
        {
            // get the argument
            CSmartPtr<str_utfn> spOption;
            GetArgument(z, spOption);
            if (spOption == APE_NULL)
                break; // we reached the end

            // check for known arguments
            // put full words before short stuff like -r since that can also be in the full words
            if (_wcsnicmp(spOption, L"-threads=", 9) == 0)
            {
                rnThreads = _wtoi(&spOption[9]);
            }
            else if (_wcsnicmp(spOption, L"-readfullinput", 14) == 0)
            {
                rbReadFullInput = true;
            }
            else if (_wcsnicmp(spOption, L"-tagdump", 8) == 0)
            {
                rnMode = APE_MODE_TAG_DUMP;
            }
            else if (_wcsnicmp(spOption, L"-c", 2) == 0)
            {
                rnMode = APE_MODE_COMPRESS;
                rnCompressionLevel = _wtoi(&spOption[2]);
            }
            else if (_wcsnicmp(spOption, L"-d", 2) == 0)
            {
                rnMode = APE_MODE_DECOMPRESS;
            }
            else if (wcsncmp(spOption, L"-V", 2) == 0)
            {
                rnMode = APE_MODE_VERIFY_FULL;
            }
            else if (wcsncmp(spOption, L"-v", 2) == 0)
            {
                rnMode = APE_MODE_VERIFY;
            }
            else if (_wcsnicmp(spOption, L"-n", 2) == 0)
            {
                rnMode = APE_MODE_CONVERT;
                rnCompressionLevel = _wtoi(&spOption[2]);
            }
            else if (_wcsnicmp(spOption, L"-r", 2) == 0)
            {
                rnMode = APE_MODE_REMOVE_TAG;
            }
            else if (_wcsnicmp(spOption, L"-t", 2) == 0)
            {
                if (rnMode == APE_MODE_UNDEFINED)
                    rnMode = APE_MODE_TAG;
                GetArgument(z + 1, rspTagSwitch);
                z++;
            }
            else if (_wcsnicmp(spOption, L"-L", 2) == 0)
            {
                rnMode = APE_MODE_CONVERT_TAG_TO_LEGACY;
            }
            else if (rspInputFilename == APE_NULL)
            {
                GetArgument(z, rspInputFilename);
            }
            else if (rspOutputFilename == APE_NULL)
            {
                GetArgument(z, rspOutputFilename);
            }
        }

        // validate
        if ((rspInputFilename != APE_NULL) && (FileExists(rspInputFilename) == false))
        {
            rspInputFilename.Delete();
        }
    }
};

/**************************************************************************************************
Gets a parameter from an array
**************************************************************************************************/
static str_utfn * GetParameterFromList(const str_utfn * pList, const str_utfn * pDelimiter, int nCount)
{
    const str_utfn * pHead = pList;
    const str_utfn * pTail = wcsstr(pHead, pDelimiter);
    while (pTail != APE_NULL)
    {
        int nBufferSize = static_cast<int>(pTail - pHead);
        str_utfn * pBuffer = new str_utfn [static_cast<size_t>(nBufferSize) + 1];
        memcpy(pBuffer, pHead, static_cast<size_t>(nBufferSize) * sizeof(pBuffer[0]));
        pBuffer[nBufferSize] = 0;

        pHead = pTail + wcslen(pDelimiter);
        pTail = wcsstr(pHead, pDelimiter);

        nCount--;
        if (nCount < 0)
            return pBuffer;

        delete [] pBuffer;
    }

    if ((*pHead != 0) && (nCount == 0))
    {
        int nBufferSize = static_cast<int>(wcslen(pHead));
        str_utfn * pBuffer = new str_utfn [static_cast<size_t>(nBufferSize) + 1];
        memcpy(pBuffer, pHead, static_cast<size_t>(nBufferSize) * sizeof(pBuffer[0]));
        pBuffer[nBufferSize] = 0;
        return pBuffer;
    }

    return APE_NULL;
}

/**************************************************************************************************
Displays the proper usage for MAC.exe
**************************************************************************************************/
static void DisplayProperUsage(FILE * pFile)
{
    fwprintf(pFile, L"Proper Usage: [EXE] [Input File] [Output File] [Mode]\n\n");

    fwprintf(pFile, L"Modes:\n");
    fwprintf(pFile, L"    Compress (fast): '-c1000'\n");
    fwprintf(pFile, L"    Compress (normal): '-c2000'\n");
    fwprintf(pFile, L"    Compress (high): '-c3000'\n");
    fwprintf(pFile, L"    Compress (extra high): '-c4000'\n");
    fwprintf(pFile, L"    Compress (insane): '-c5000'\n");
    fwprintf(pFile, L"    Decompress: '-d'\n");
    fwprintf(pFile, L"    Verify: '-v'\n");
    fwprintf(pFile, L"    Full Verify: '-V'\n");
    fwprintf(pFile, L"    Convert: '-nXXXX'\n");
    fwprintf(pFile, L"    Tag: '-t'\n");
    fwprintf(pFile, L"    Remove Tag: '-r'\n");
    fwprintf(pFile, L"    Convert to ID3v1 (needed by some players, etc.): '-L'\n\n");

    fwprintf(pFile, L"Options:\n");
    fwprintf(pFile, L"    Set the number of threads when compressing or decompressing: -threads=#'\n\n");
    fwprintf(pFile, L"    Read the entire file until the end of file if it's unknown length so the seek table can be made perfect: -readfullinput'\n\n");

    fwprintf(pFile, L"Examples:\n");
    fwprintf(pFile, L"    Compress: mac.exe \"Metallica - One.wav\" \"Metallica - One.ape\" -c2000\n");
    fwprintf(pFile, L"    Compress: mac.exe \"Metallica - One.wav\" \"Metallica - One.ape\" -c2000 -threads=16 -t \"Artist=Metallica|Album=Black|Name=One\"\n");
    fwprintf(pFile, L"    Compress: mac.exe \"Metallica - One.wav\" \"Metallica - One.ape\" -c2000 -t \"Artist=Metallica|Album=Black|Name=One\"\n");
    fwprintf(pFile, L"    Compress: mac.exe \"Metallica - One.wav\" auto -c2000\n");
    fwprintf(pFile, L"    Transcode from pipe: ffmpeg.exe -i \"Metallica - One.flac\" -f wav - | mac.exe - \"Metallica - One.ape\" -c2000\n");
    fwprintf(pFile, L"    Decompress: mac.exe \"Metallica - One.ape\" \"Metallica - One.wav\" -d\n");
    fwprintf(pFile, L"    Decompress: mac.exe \"Metallica - One.ape\" auto -d\n");
    fwprintf(pFile, L"    Decompress: mac.exe \"Metallica - One.ape\" \"Metallica - One.wav\" -d -threads=16\n");
    fwprintf(pFile, L"    Verify: mac.exe \"Metallica - One.ape\" -v\n");
    fwprintf(pFile, L"    Full Verify: mac.exe \"Metallica - One.ape\" -V\n");
    fwprintf(pFile, L"    Tag: mac.exe \"Metallica - One.ape\" -t \"Artist=Metallica|Album=Black|Name=One|Comment=\\\"This is in quotes\\\"\"\n");
    fwprintf(pFile, L"    Remove tag: mac.exe \"Metallica - One.ape\" -r\n");
}

/**************************************************************************************************
Progress callback
**************************************************************************************************/
class CConsoleProgressCallback : public IAPEProgressCallback
{
public:
    CConsoleProgressCallback()
    {
    }

    void Progress(int nPercentageDone) APE_OVERRIDE
    {
        // calculate the progress
        double dProgress = nPercentageDone / 1.e5;                                                    // [0...1]
        double dElapsed = m_Duration.GetElapsedSeconds();                                             // seconds
        double dRemaining = (nPercentageDone > 0) ? dElapsed * ((1.0 / dProgress) - 1.0) : 0;         // seconds

        // output the progress
        fwprintf(stderr, L"Progress: %.1f%% (%.1f seconds remaining, %.1f seconds total)          \r",
            dProgress * 100, dRemaining, dElapsed);

        // don't forget to flush!
        fflush(stderr);

        // update the title
        #ifdef PLATFORM_WINDOWS
            wchar_t cTitle[1024];
            swprintf_s(cTitle, 1024, L"%.1f%% - Monkey's Audio", dProgress * 100);
            SetConsoleTitleW(cTitle);
        #endif
    }

    int GetKillFlag() APE_OVERRIDE
    {
        return APE_KILL_FLAG_CONTINUE;
    }

protected:
    CAPEDuration m_Duration;
};

/**************************************************************************************************
CtrlHandler callback
**************************************************************************************************/
#ifdef PLATFORM_WINDOWS
static BOOL CALLBACK CtrlHandlerCallback(DWORD dwCtrlTyp)
{
    switch (dwCtrlTyp)
    {
    case CTRL_C_EVENT:
        fputws(L"\n\nCtrl+C: MAC has been interrupted !!!\n", stderr);
        break;
    case CTRL_BREAK_EVENT:
        fputws(L"\n\nBreak: MAC has been interrupted !!!\n", stderr);
        break;
    default:
        return false;
    }

    fflush(stderr);
    ExitProcess(666);
}
#endif

/**************************************************************************************************
Tag
**************************************************************************************************/
static int Tag(const str_utfn * pFilename, const str_utfn * pTagString)
{
    // check for NULL
    if ((pFilename == APE_NULL) || (pTagString == APE_NULL))
        return APE_ERROR_INVALID_FUNCTION_PARAMETER;

    int nRetVal = APE_ERROR_UNDEFINED;

    // create the decoder
    int nFunctionRetVal = APE_ERROR_SUCCESS;
    CSmartPtr<IAPEDecompress> spAPEDecompress;
    try
    {
        spAPEDecompress.Assign(CreateIAPEDecompress(pFilename, &nFunctionRetVal, false, true, false));
        if (spAPEDecompress == APE_NULL || nFunctionRetVal != APE_ERROR_SUCCESS) APE_THROW(nFunctionRetVal);

        // get the input format
        APE::IAPETag * pTag = APE_NULL;
        pTag = spAPEDecompress->GetTag();

        if (pTag == APE_NULL)
            throw(APE_ERROR_UNDEFINED);

        fwprintf(stderr, L"%s\r\n", pTagString);

        // set fields
        for (int nCount = 0; true; nCount++)
        {
            CSmartPtr<str_utfn> spParameter(GetParameterFromList(pTagString, L"|", nCount), true);
            if (spParameter == APE_NULL)
                break;

            str_utfn * pEqual = wcsstr(spParameter, L"=");
            if (pEqual != APE_NULL)
            {
                int nCharacters = static_cast<int>(pEqual - spParameter);
                CSmartPtr<str_utfn> spLeft(new str_utfn [static_cast<size_t>(nCharacters) + 1], true);
                wcsncpy_s(spLeft, static_cast<size_t>(nCharacters) + 1, spParameter, static_cast<size_t>(nCharacters));
                spLeft[nCharacters] = 0;

                nCharacters = static_cast<int>(wcslen(&pEqual[1]));
                CSmartPtr<str_utfn> spRight(new str_utfn [static_cast<size_t>(nCharacters) + 1], true);
                wcscpy_s(spRight, static_cast<size_t>(nCharacters) + 1, &pEqual[1]);
                spRight[nCharacters] = 0;

                fwprintf(stderr, L"%s -> %s\r\n", spLeft.GetPtr(), spRight.GetPtr());

                if (_wcsicmp(spLeft, L"cover") == 0)
                {
                    // open the file
                    APE::CSmartPtr<IAPEIO> spIO(CreateIAPEIO());
                    if (spIO->Open(spRight) == APE_ERROR_SUCCESS)
                    {
                        // get the extension
                        const str_utfn * pExtension = &spRight[wcslen(spRight)];
                        while ((pExtension > spRight) && (*pExtension != '.'))
                            pExtension--;

                        // read the file
                        size_t nBufferBytes = wcslen(pExtension) + 1 + static_cast<size_t>(spIO->GetSize());
                        APE::CSmartPtr<char> spBuffer(new char [nBufferBytes], true);

                        // copy extension (and NULL terminate)
                        for (int z = 0; z < static_cast<int>(wcslen(pExtension)) + 1; z++)
                            spBuffer[z] = static_cast<char>(pExtension[z]);

                        // read data
                        spIO->Read(&spBuffer[wcslen(pExtension) + 1], spIO->GetSize());

                        // set
                        pTag->SetFieldBinary(APE_TAG_FIELD_COVER_ART_FRONT, spBuffer, static_cast<intn>(nBufferBytes), TAG_FIELD_FLAG_DATA_TYPE_BINARY);
                    }

                }
                else
                {
                    pTag->SetFieldString(spLeft, spRight);
                }
            }
        }

        // save
        if (pTag->Save(false) == APE_ERROR_SUCCESS)
        {
            nRetVal = APE_ERROR_SUCCESS;
        }
    }
    catch (...)
    {
        nRetVal = APE_ERROR_UNDEFINED;
    }

    return nRetVal;
}

/**************************************************************************************************
Remove tags
**************************************************************************************************/
static int RemoveTags(const str_utfn * pFilename)
{
    int nRetVal = APE_ERROR_UNDEFINED;

    // create the decoder
    int nFunctionRetVal = APE_ERROR_SUCCESS;
    CSmartPtr<IAPEDecompress> spAPEDecompress;
    try
    {
        spAPEDecompress.Assign(CreateIAPEDecompress(pFilename, &nFunctionRetVal, false, true, false));
        if (spAPEDecompress == APE_NULL || nFunctionRetVal != APE_ERROR_SUCCESS) APE_THROW(nFunctionRetVal);

        // get the input format
        APE::IAPETag * pTag = spAPEDecompress->GetTag();
        if (pTag == APE_NULL)
            throw(APE_ERROR_UNDEFINED);

        // remove the tag
        if (pTag->Remove(true) == APE_ERROR_SUCCESS)
        {
            nRetVal = APE_ERROR_SUCCESS;
        }
    }
    catch (...)
    {
        nRetVal = APE_ERROR_UNDEFINED;
    }

    return nRetVal;
}

/**************************************************************************************************
Convert to legacy
**************************************************************************************************/
static int ConvertTagsToLegacy(const str_utfn * pFilename)
{
    int nRetVal = APE_ERROR_UNDEFINED;

    // create the decoder
    int nFunctionRetVal = APE_ERROR_SUCCESS;
    CSmartPtr<IAPEDecompress> spAPEDecompress;
    try
    {
        spAPEDecompress.Assign(CreateIAPEDecompress(pFilename, &nFunctionRetVal, false, true, false));
        if (spAPEDecompress == APE_NULL || nFunctionRetVal != APE_ERROR_SUCCESS) APE_THROW(nFunctionRetVal);

        // get the input format
        APE::IAPETag * pTag = spAPEDecompress->GetTag();
        if (pTag == APE_NULL)
            APE_THROW(APE_ERROR_UNDEFINED);

        if (pTag->GetHasID3Tag())
        {
            // already done
            nRetVal = APE_ERROR_SUCCESS;
        }
        else if (pTag->Save(true) == APE_ERROR_SUCCESS)
        {
            // converted the tag
            nRetVal = APE_ERROR_SUCCESS;
        }
    }
    catch (...)
    {
        nRetVal = APE_ERROR_UNDEFINED;
    }

    return nRetVal;
}

/**************************************************************************************************
Tag dump
**************************************************************************************************/
static int TagDump(const str_utfn * pFilename)
{
    int nRetVal = APE_ERROR_UNDEFINED;

    // create the decoder
    int nFunctionRetVal = APE_ERROR_SUCCESS;
    CSmartPtr<IAPEDecompress> spAPEDecompress;
    try
    {
        spAPEDecompress.Assign(CreateIAPEDecompress(pFilename, &nFunctionRetVal, false, true, false));
        if (spAPEDecompress == APE_NULL || nFunctionRetVal != APE_ERROR_SUCCESS) APE_THROW(nFunctionRetVal);

        // get the input format
        APE::IAPETag * pTag = spAPEDecompress->GetTag();
        if (pTag == APE_NULL)
            APE_THROW(APE_ERROR_UNDEFINED);

        // dump tag
        str_utfn cTag[4096];
        APE_CLEAR(cTag);
        pTag->OutputTag(cTag, 4096);

        // output
        fwprintf(stderr, L"%s", cTag);

        // success
        nRetVal = APE_ERROR_SUCCESS;
    }
    catch (...)
    {
        nRetVal = APE_ERROR_UNDEFINED;
    }

    return nRetVal;
}


/**************************************************************************************************
Handle auto for an output filename
**************************************************************************************************/
static void HandleAuto(CSmartPtr<str_utfn> & rspInputFilename, CSmartPtr<str_utfn> & rspOutputFilename, bool bAPEType)
{
    // build the output filename
    const str_utfn * AUTO = L"auto";
    if ((rspOutputFilename == APE_NULL) || (wcslen(rspOutputFilename) == 0) || (_wcsicmp(rspOutputFilename, AUTO) == 0))
    {
        // build the output filename
        const size_t nOutputNameLength = wcslen(rspInputFilename) + 32; // length of extension added is eight characters at most
        rspOutputFilename.AllocateArray(static_cast<int>(nOutputNameLength));
        wcscpy_s(rspOutputFilename, nOutputNameLength, rspInputFilename);

        // remove the extension
        str_utfn * pExtension = wcsrchr(rspOutputFilename, '.');
        if (pExtension != APE_NULL)
            *pExtension = 0; // switch to NULL so we don't have an extension

        // put together and fill spOutputFilename
        if (bAPEType)
        {
            // add the .ape extension
            wcscat_s(rspOutputFilename, nOutputNameLength, L".ape");
        }
        else
        {
            // add the new extension
            APE::str_ansi cFileType[8] = { 0 };
            GetAPEFileType(rspInputFilename, cFileType);
            CSmartPtr<APE::str_utfn> spFileTypeUTFN(CAPECharacterHelper::GetUTFNFromANSI(cFileType), true);

            // put together and fill spOutputFilename
            wcscat_s(rspOutputFilename, nOutputNameLength, spFileTypeUTFN);
        }
    }
}

/**************************************************************************************************
Main (the main function)
**************************************************************************************************/
#ifndef PLATFORM_WINDOWS
int main(int argc, char * argv[])
#else
int _tmain(int argc, TCHAR * argv[])
#endif
{
    // variable declares
    int nRetVal = APE_ERROR_UNDEFINED;

    // initialize
    #ifdef PLATFORM_WINDOWS
        SetErrorMode(SetErrorMode(0x0003) | 0x0003);
        SetConsoleCtrlHandler(CtrlHandlerCallback, true);
        (void)_setmode(_fileno(stderr), _O_U16TEXT);
    #endif

    // create callbacks
    CConsoleProgressCallback Callback;
    CAPEProgressCallbackInfo CallbackInfo = { &Callback, APE_NULL, APE_NULL, APE_NULL };

    // arguments
    CArguments Arguments(argc, argv);

    // output the header
    fwprintf(stderr, APE_CONSOLE_NAME);

    // make sure there are at least four arguments
    if (argc < 3)
    {
        DisplayProperUsage(stderr);
        exit(-1);
    }

    // get the arguments
    int nMode = APE_MODE_UNDEFINED;
    int nCompressionLevel = APE_COMPRESSION_LEVEL_NORMAL;
    int nThreads = 1;
    bool bReadFullInput = false;
    APE::CSmartPtr<APE::str_utfn> spTagSwitch;
    APE::CSmartPtr<APE::str_utfn> spInputFilename;
    APE::CSmartPtr<APE::str_utfn> spOutputFilename;
    Arguments.GetOptions(nMode, nCompressionLevel, nThreads, bReadFullInput, spTagSwitch, spInputFilename, spOutputFilename);

    // verify that the input file exists (we check existence when we parse the options)
    if (spInputFilename == APE_NULL)
    {
        fwprintf(stderr, L"Input file not found...\n\n");
        exit(-1);
    }

    // error check the mode
    if (nMode == APE_MODE_UNDEFINED)
    {
        DisplayProperUsage(stderr);
        exit(-1);
    }

    // get and error check the compression level
    if (nMode == APE_MODE_COMPRESS || nMode == APE_MODE_CONVERT)
    {
        if (nCompressionLevel != APE_COMPRESSION_LEVEL_FAST &&
            nCompressionLevel != APE_COMPRESSION_LEVEL_NORMAL &&
            nCompressionLevel != APE_COMPRESSION_LEVEL_HIGH &&
            nCompressionLevel != APE_COMPRESSION_LEVEL_EXTRA_HIGH &&
            nCompressionLevel != APE_COMPRESSION_LEVEL_INSANE)
        {
            DisplayProperUsage(stderr);
            return APE_ERROR_UNDEFINED;
        }
    }

    // set the initial tick count
    CAPEDuration Duration;

    // process
#ifdef APE_SUPPORT_COMPRESS
    if (nMode == APE_MODE_COMPRESS)
    {
        str_utfn cCompressionLevel[16]; APE_CLEAR(cCompressionLevel);
        GetAPECompressionLevelName(nCompressionLevel, cCompressionLevel, 16, false);

        fwprintf(stderr, L"Compressing (%ls)...\n", cCompressionLevel);

        // build the output filename
        HandleAuto(spInputFilename, spOutputFilename, true);

        // compress
        nRetVal = CompressFileW(spInputFilename, spOutputFilename, nCompressionLevel, &CallbackInfo, nThreads, APE_NULL, bReadFullInput);

        // tag
        if ((nRetVal == APE_ERROR_SUCCESS) && (spTagSwitch != APE_NULL))
        {
            fwprintf(stderr, L"\nTagging...\n");

            nRetVal = Tag(spOutputFilename, spTagSwitch);
        }
    }
    else if (nMode == APE_MODE_DECOMPRESS)
#else
    if (nMode == APE_MODE_DECOMPRESS)
#endif
    {
        fwprintf(stderr, L"Decompressing...\n");

        // build the output filename
        HandleAuto(spInputFilename, spOutputFilename, false);

        // decompress
        nRetVal = DecompressFileW(spInputFilename, spOutputFilename, &CallbackInfo, nThreads);
    }
    else if (nMode == APE_MODE_VERIFY)
    {
        fwprintf(stderr, L"Verifying...\n");
        nRetVal = VerifyFileW(spInputFilename, &CallbackInfo, true, nThreads);
    }
    else if (nMode == APE_MODE_VERIFY_FULL)
    {
        fwprintf(stderr, L"Full verifying...\n");
        nRetVal = VerifyFileW(spInputFilename, &CallbackInfo, false, nThreads);
    }
    else if (nMode == APE_MODE_CONVERT)
    {
        fwprintf(stderr, L"Converting...\n");
        nRetVal = ConvertFileW(spInputFilename, spOutputFilename, nCompressionLevel, &CallbackInfo, nThreads);
    }
    else if (nMode == APE_MODE_TAG)
    {
        fwprintf(stderr, L"Tagging...\n");
        nRetVal = Tag(spInputFilename, spTagSwitch);
    }
    else if (nMode == APE_MODE_REMOVE_TAG)
    {
        fwprintf(stderr, L"Removing tags...\n");
        nRetVal = RemoveTags(spInputFilename);
    }
    else if (nMode == APE_MODE_CONVERT_TAG_TO_LEGACY)
    {
        fwprintf(stderr, L"Converting tag to ID3v1...\n");
        nRetVal = ConvertTagsToLegacy(spInputFilename);
    }
    else if (nMode == APE_MODE_TAG_DUMP)
    {
        fwprintf(stderr, L"Dumping tags...\n");
        nRetVal = TagDump(spInputFilename);
    }

    if (nRetVal == APE_ERROR_SUCCESS)
        fwprintf(stderr, L"\nSuccess\n");
    else
        fwprintf(stderr, L"\nError: %i\n", nRetVal);

    return nRetVal;
}

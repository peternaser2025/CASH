export type ApprovalStatus = 'draft' | 'pending_approval' | 'approved';

export interface CompanyPrintProfile {
  companyNameAr: string;
  companyNameEn: string;
  subTitleAr: string;
  subTitleEn: string;
  commercialRegistration: string;
  taxNumber: string;
  phone: string;
  email: string;
  address: string;
  currency: string;
  logoUrl?: string;
  stampText: string;
}

export interface PrintDisplayOptions {
  paperSize: 'A4-portrait' | 'A4-landscape' | 'A5-portrait' | 'thermal-80mm';
  showLetterhead: boolean;
  showSignatures: boolean;
  showStamp: boolean;
  showQRCode: boolean;
  watermark: 'none' | 'approved' | 'original' | 'draft' | 'confidential';
  fontSize: 'compact' | 'standard' | 'large';
  colorMode: 'color' | 'monochrome';
}

// Neutral identity defaults anchored to Settings (no hardcoded fake CR/phone/tax placeholders)
export const DEFAULT_COMPANY_PROFILE: CompanyPrintProfile = {
  companyNameAr: 'المؤسسة المالية',
  companyNameEn: 'KWD Finance Pro',
  subTitleAr: 'الإدارة المالية والمحاسبية — الخزينة والعهد النقدية',
  subTitleEn: 'Financial & Accounting Administration',
  commercialRegistration: '',
  taxNumber: '',
  phone: '',
  email: '',
  address: '',
  currency: 'د.ك (KWD)',
  stampText: ''
};

export const DEFAULT_PRINT_OPTIONS: PrintDisplayOptions = {
  paperSize: 'A4-portrait',
  showLetterhead: true,
  showSignatures: true,
  showStamp: false, // Stamps are strictly gated behind explicit document approval
  showQRCode: true,
  watermark: 'draft',
  fontSize: 'standard',
  colorMode: 'color'
};

const STORAGE_KEY_COMPANY = 'kwd_print_company_profile_v2';
const STORAGE_KEY_SETTINGS_COMPANY = 'kwd_company_profile';
const STORAGE_KEY_OPTIONS = 'kwd_print_display_options_v2';

export const getCompanyProfile = (): CompanyPrintProfile => {
  try {
    const savedPrint = localStorage.getItem(STORAGE_KEY_COMPANY);
    const savedSettings = localStorage.getItem(STORAGE_KEY_SETTINGS_COMPANY);

    const parsedPrint = savedPrint ? JSON.parse(savedPrint) : {};
    const parsedSettings = savedSettings ? JSON.parse(savedSettings) : {};

    // Settings Company Profile takes precedence for core identity fields
    return {
      ...DEFAULT_COMPANY_PROFILE,
      ...parsedPrint,
      ...(parsedSettings.companyName ? { companyNameAr: parsedSettings.companyName } : {}),
      ...(parsedSettings.brandTagline ? { subTitleAr: parsedSettings.brandTagline } : {}),
      ...(parsedSettings.crNumber !== undefined ? { commercialRegistration: parsedSettings.crNumber } : {}),
      ...(parsedSettings.taxNumber !== undefined ? { taxNumber: parsedSettings.taxNumber } : {}),
      ...(parsedSettings.phone !== undefined ? { phone: parsedSettings.phone } : {}),
      ...(parsedSettings.email !== undefined ? { email: parsedSettings.email } : {}),
      ...(parsedSettings.address !== undefined ? { address: parsedSettings.address } : {}),
      ...(parsedSettings.currency ? { currency: parsedSettings.currency } : {})
    };
  } catch (e) {
    console.warn('Error reading company print profile:', e);
  }
  return DEFAULT_COMPANY_PROFILE;
};

export const saveCompanyProfile = (profile: CompanyPrintProfile): void => {
  try {
    localStorage.setItem(STORAGE_KEY_COMPANY, JSON.stringify(profile));
    // Keep Settings company profile synchronized bidirectionally
    const existingSettings = localStorage.getItem(STORAGE_KEY_SETTINGS_COMPANY);
    const parsed = existingSettings ? JSON.parse(existingSettings) : {};
    localStorage.setItem(STORAGE_KEY_SETTINGS_COMPANY, JSON.stringify({
      ...parsed,
      companyName: profile.companyNameAr,
      brandTagline: profile.subTitleAr,
      crNumber: profile.commercialRegistration,
      taxNumber: profile.taxNumber,
      phone: profile.phone,
      email: profile.email,
      address: profile.address,
      currency: profile.currency
    }));
  } catch (e) {
    console.warn('Error saving company print profile:', e);
  }
};

export const getPrintDisplayOptions = (): PrintDisplayOptions => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY_OPTIONS);
    if (saved) {
      return { ...DEFAULT_PRINT_OPTIONS, ...JSON.parse(saved) };
    }
  } catch (e) {
    console.warn('Error reading print display options:', e);
  }
  return DEFAULT_PRINT_OPTIONS;
};

export const savePrintDisplayOptions = (options: PrintDisplayOptions): void => {
  try {
    localStorage.setItem(STORAGE_KEY_OPTIONS, JSON.stringify(options));
  } catch (e) {
    console.warn('Error saving print display options:', e);
  }
};

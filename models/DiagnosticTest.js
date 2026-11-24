import mongoose from 'mongoose';

/**
 * Diagnostic Test Clinical Metric / Parameter Sub-schema
 * Defines individual parameters for a test (e.g., for CBC: Hb, WBC, Platelets)
 * with units and normal reference ranges.
 */
const DiagnosticTestMetricSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Metric name is required'],
      trim: true,
    },
    key: {
      type: String,
      required: [true, 'Metric key is required'],
      trim: true,
      lowercase: true,
    },
    unit: {
      type: String,
      trim: true,
      default: '',
    },
    referenceRange: {
      type: String,
      trim: true,
      default: '',
    },
    fieldType: {
      type: String,
      enum: ['number', 'text', 'select'],
      default: 'number',
    },
    options: {
      type: [String],
      default: [],
    },
    isRequired: {
      type: Boolean,
      default: true,
    },
  },
  { _id: false }
);

/**
 * Master Diagnostic Laboratory Test Catalog Model (RM-LAB-001)
 * Manages hospital diagnostic test profiles, fees in PKR, sample specifications,
 * turnaround targets, and clinical metric fields for reports.
 */
const DiagnosticTestSchema = new mongoose.Schema(
  {
    testCode: {
      type: String,
      required: [true, 'Test code is required'],
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    testName: {
      type: String,
      required: [true, 'Test name is required'],
      trim: true,
      index: true,
    },
    category: {
      type: String,
      required: [true, 'Test category is required'],
      enum: [
        'Hematology',
        'Biochemistry',
        'Pathology',
        'Microbiology',
        'Endocrinology',
        'Radiology',
        'Cardiology',
        'General Diagnostic',
      ],
      default: 'General Diagnostic',
      index: true,
    },
    price: {
      type: Number,
      required: [true, 'Test fee in PKR is required'],
      min: [0, 'Price cannot be negative'],
      default: 0,
    },
    specimenType: {
      type: String,
      trim: true,
      default: 'Whole Blood (EDTA)',
    },
    turnaroundHours: {
      type: Number,
      default: 4,
      min: 1,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    metrics: {
      type: [DiagnosticTestMetricSchema],
      default: [],
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// High-frequency indexes for catalog search and department filtering
DiagnosticTestSchema.index({ testName: 'text', testCode: 'text' });
DiagnosticTestSchema.index({ category: 1, isActive: 1 });

/**
 * Default standard hospital laboratory diagnostic catalog in Pakistani Rupees (PKR)
 */
export const DEFAULT_DIAGNOSTIC_CATALOG = [
  {
    testCode: 'T-CBC',
    testName: 'Complete Blood Count (CBC) with ESR',
    category: 'Hematology',
    price: 950,
    specimenType: 'Whole Blood (EDTA)',
    turnaroundHours: 3,
    description: 'Comprehensive evaluation of red cells, white cells, hemoglobin, and platelets.',
    metrics: [
      { name: 'Hemoglobin (Hb)', key: 'hb', unit: 'g/dL', referenceRange: '13.5 - 17.5 (M), 12.0 - 15.5 (F)', fieldType: 'number', isRequired: true },
      { name: 'Total Leukocyte Count (WBC)', key: 'wbc', unit: 'K/µL', referenceRange: '4.0 - 11.0', fieldType: 'number', isRequired: true },
      { name: 'Platelet Count', key: 'platelets', unit: 'K/µL', referenceRange: '150 - 450', fieldType: 'number', isRequired: true },
      { name: 'Erythrocyte Count (RBC)', key: 'rbc', unit: 'M/µL', referenceRange: '4.5 - 5.9 (M), 4.1 - 5.1 (F)', fieldType: 'number', isRequired: false },
      { name: 'ESR (Westergren)', key: 'esr', unit: 'mm/hr', referenceRange: '0 - 15 (M), 0 - 20 (F)', fieldType: 'number', isRequired: false },
    ],
  },
  {
    testCode: 'T-FBS',
    testName: 'Fasting Blood Sugar (FBS)',
    category: 'Biochemistry',
    price: 350,
    specimenType: 'Fluoride Plasma',
    turnaroundHours: 2,
    description: 'Plasma glucose test after minimum 8-10 hours fasting.',
    metrics: [
      { name: 'Fasting Glucose', key: 'glucose', unit: 'mg/dL', referenceRange: '70 - 99', fieldType: 'number', isRequired: true },
    ],
  },
  {
    testCode: 'T-HBA1C',
    testName: 'Glycated Hemoglobin (HbA1c)',
    category: 'Biochemistry',
    price: 1400,
    specimenType: 'Whole Blood (EDTA)',
    turnaroundHours: 4,
    description: 'Monitors long-term 3-month glycemic control.',
    metrics: [
      { name: 'HbA1c Level', key: 'hba1c', unit: '%', referenceRange: '< 5.7 (Normal), 5.7 - 6.4 (Prediabetes)', fieldType: 'number', isRequired: true },
      { name: 'Estimated Average Glucose (eAG)', key: 'eag', unit: 'mg/dL', referenceRange: '< 117', fieldType: 'number', isRequired: false },
    ],
  },
  {
    testCode: 'T-LIP',
    testName: 'Lipid Profile (Chol, HDL, LDL, Trig)',
    category: 'Biochemistry',
    price: 1800,
    specimenType: 'Serum',
    turnaroundHours: 4,
    description: 'Assesses cardiovascular risk profile via full lipid fractions.',
    metrics: [
      { name: 'Total Cholesterol', key: 'cholesterol', unit: 'mg/dL', referenceRange: '< 200', fieldType: 'number', isRequired: true },
      { name: 'Triglycerides', key: 'triglycerides', unit: 'mg/dL', referenceRange: '< 150', fieldType: 'number', isRequired: true },
      { name: 'HDL Cholesterol', key: 'hdl', unit: 'mg/dL', referenceRange: '> 40 (M), > 50 (F)', fieldType: 'number', isRequired: true },
      { name: 'LDL Cholesterol (Calculated)', key: 'ldl', unit: 'mg/dL', referenceRange: '< 100', fieldType: 'number', isRequired: true },
    ],
  },
  {
    testCode: 'T-LFT',
    testName: 'Liver Function Panel (ALT, AST, Bilirubin)',
    category: 'Biochemistry',
    price: 1650,
    specimenType: 'Serum',
    turnaroundHours: 4,
    description: 'Hepatic enzyme integrity and biliary clearance assessment.',
    metrics: [
      { name: 'ALT / SGPT', key: 'alt', unit: 'U/L', referenceRange: '7 - 56', fieldType: 'number', isRequired: true },
      { name: 'AST / SGOT', key: 'ast', unit: 'U/L', referenceRange: '10 - 40', fieldType: 'number', isRequired: true },
      { name: 'Total Bilirubin', key: 'bilirubin', unit: 'mg/dL', referenceRange: '0.2 - 1.2', fieldType: 'number', isRequired: true },
      { name: 'Alkaline Phosphatase (ALP)', key: 'alp', unit: 'U/L', referenceRange: '44 - 147', fieldType: 'number', isRequired: false },
    ],
  },
  {
    testCode: 'T-RFT',
    testName: 'Renal Function Panel (Urea, Creatinine)',
    category: 'Biochemistry',
    price: 1500,
    specimenType: 'Serum',
    turnaroundHours: 3,
    description: 'Kidney glomerular filtration rate and nitrogen retention indicators.',
    metrics: [
      { name: 'Serum Creatinine', key: 'creatinine', unit: 'mg/dL', referenceRange: '0.7 - 1.3 (M), 0.5 - 1.1 (F)', fieldType: 'number', isRequired: true },
      { name: 'Blood Urea Nitrogen (BUN)', key: 'bun', unit: 'mg/dL', referenceRange: '7 - 20', fieldType: 'number', isRequired: true },
      { name: 'Serum Uric Acid', key: 'uricAcid', unit: 'mg/dL', referenceRange: '3.4 - 7.0', fieldType: 'number', isRequired: false },
    ],
  },
  {
    testCode: 'T-UA',
    testName: 'Urine Routine Examination (Urine R/E)',
    category: 'Pathology',
    price: 450,
    specimenType: 'Midstream Urine',
    turnaroundHours: 2,
    description: 'Physical, chemical, and microscopic urinary evaluation.',
    metrics: [
      { name: 'Physical Appearance / Color', key: 'appearance', unit: '', referenceRange: 'Pale Yellow, Clear', fieldType: 'text', isRequired: true },
      { name: 'Specific Gravity', key: 'spGravity', unit: '', referenceRange: '1.005 - 1.030', fieldType: 'text', isRequired: true },
      { name: 'pH', key: 'ph', unit: '', referenceRange: '4.6 - 8.0', fieldType: 'number', isRequired: true },
      { name: 'Protein / Albumin', key: 'protein', unit: '', referenceRange: 'Nil / Negative', fieldType: 'text', isRequired: true },
      { name: 'Pus Cells (WBC)', key: 'pusCells', unit: '/HPF', referenceRange: '0 - 5', fieldType: 'text', isRequired: true },
      { name: 'Red Blood Cells (RBC)', key: 'rbcUr', unit: '/HPF', referenceRange: '0 - 2', fieldType: 'text', isRequired: true },
    ],
  },
  {
    testCode: 'T-TSH',
    testName: 'Thyroid Stimulating Hormone (TSH)',
    category: 'Endocrinology',
    price: 1200,
    specimenType: 'Serum',
    turnaroundHours: 6,
    description: 'High-sensitivity chemiluminescence immunoassay for thyroid function.',
    metrics: [
      { name: 'TSH Ultrasensitive', key: 'tsh', unit: 'µIU/mL', referenceRange: '0.4 - 4.2', fieldType: 'number', isRequired: true },
    ],
  },
  {
    testCode: 'T-ECG',
    testName: 'Electrocardiogram (12-Lead ECG)',
    category: 'Cardiology',
    price: 1000,
    specimenType: 'Non-Invasive Diagnostic',
    turnaroundHours: 1,
    description: '12-lead cardiac rhythm, axis, and ischemia tracing.',
    metrics: [
      { name: 'Ventricular Rate', key: 'heartRate', unit: 'bpm', referenceRange: '60 - 100', fieldType: 'number', isRequired: true },
      { name: 'Rhythm Description', key: 'rhythm', unit: '', referenceRange: 'Normal Sinus Rhythm', fieldType: 'text', isRequired: true },
      { name: 'ST-T Wave Changes', key: 'stChanges', unit: '', referenceRange: 'No acute ST elevation/depression', fieldType: 'text', isRequired: false },
    ],
  },
  {
    testCode: 'T-CXR',
    testName: 'Chest X-Ray (PA View)',
    category: 'Radiology',
    price: 1500,
    specimenType: 'Digital Radiograph',
    turnaroundHours: 2,
    description: 'Digital plain radiography of pulmonary parenchyma and cardiac silhouette.',
    metrics: [
      { name: 'Lung Fields', key: 'lungFields', unit: '', referenceRange: 'Clear, no focal consolidation or effusion', fieldType: 'text', isRequired: true },
      { name: 'Cardiothoracic Ratio (CTR)', key: 'ctr', unit: '', referenceRange: '< 50% (Normal cardiac size)', fieldType: 'text', isRequired: true },
    ],
  },
  {
    testCode: 'T-USG',
    testName: 'Ultrasound Abdomen & Pelvis',
    category: 'Radiology',
    price: 2500,
    specimenType: 'Ultrasound Examination',
    turnaroundHours: 2,
    description: 'Real-time abdominal visceral, hepatic, renal, and pelvic sonography.',
    metrics: [
      { name: 'Sonographic Impression', key: 'impression', unit: '', referenceRange: 'Normal parenchymal architecture', fieldType: 'text', isRequired: true },
    ],
  },
  {
    testCode: 'T-DENGUE',
    testName: 'Dengue NS1 Antigen & Serology',
    category: 'Microbiology',
    price: 1800,
    specimenType: 'Serum',
    turnaroundHours: 2,
    description: 'Rapid immunochromatographic assay for acute dengue viremia and antibodies.',
    metrics: [
      { name: 'Dengue NS1 Antigen', key: 'ns1', unit: '', referenceRange: 'Negative', fieldType: 'select', options: ['Negative', 'Positive'], isRequired: true },
      { name: 'Dengue IgM Antibody', key: 'igm', unit: '', referenceRange: 'Negative', fieldType: 'select', options: ['Negative', 'Positive'], isRequired: true },
      { name: 'Dengue IgG Antibody', key: 'igg', unit: '', referenceRange: 'Negative', fieldType: 'select', options: ['Negative', 'Positive'], isRequired: true },
    ],
  },
];

export default mongoose.models.DiagnosticTest || mongoose.model('DiagnosticTest', DiagnosticTestSchema);

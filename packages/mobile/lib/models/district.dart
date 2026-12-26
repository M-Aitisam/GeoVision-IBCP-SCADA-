class District {
  const District({required this.regionId, required this.name, required this.province});

  final String regionId;
  final String name;
  final String? province;

  factory District.fromJson(Map<String, dynamic> json) => District(
        regionId: json['region_id'] as String,
        name: json['district'] as String? ?? json['region_id'] as String,
        province: json['province'] as String?,
      );
}

/// One day of the forecast. [level] is null when no forecast was made for that day.
class ForecastDay {
  const ForecastDay({required this.day, required this.date, this.level, this.confidence});

  final int day;
  final DateTime date;
  final String? level;
  final double? confidence;

  factory ForecastDay.fromJson(Map<String, dynamic> json) => ForecastDay(
        day: json['day'] as int,
        date: DateTime.parse(json['date'] as String),
        level: json['class_name'] as String?,
        confidence: (json['confidence'] as num?)?.toDouble(),
      );
}

/// One district of GET /officer/overview.
class DistrictOverview {
  const DistrictOverview({
    required this.district,
    required this.openAlerts,
    required this.forecast,
    this.droughtScore,
    this.droughtLevel,
    this.scoreDate,
  });

  final District district;
  final int openAlerts;
  final List<ForecastDay> forecast;

  /// 0 driest, 100 healthiest.
  final double? droughtScore;
  final String? droughtLevel;
  final DateTime? scoreDate;

  factory DistrictOverview.fromJson(Map<String, dynamic> json) {
    // The weekly index needs years of rainfall and is missing for most
    // districts; the score measured for the daily forecast stands in for it.
    final weekly = json['drought_score'] as Map<String, dynamic>?;
    final daily = json['forecast'] as Map<String, dynamic>?;
    final score = (weekly?['drought_score'] ?? daily?['current_score']) as num?;
    final date = (weekly != null ? weekly['score_date'] : daily?['data_as_of']) as String?;
    return DistrictOverview(
      district: District.fromJson(json),
      openAlerts: (json['alerts'] as Map?)?['open'] as int? ?? 0,
      forecast: [for (final d in json['forecast_days'] as List? ?? const []) ForecastDay.fromJson(d as Map<String, dynamic>)],
      droughtScore: score?.toDouble(),
      droughtLevel: (weekly != null ? weekly['severity'] : daily?['current_class_name']) as String?,
      scoreDate: date == null ? null : DateTime.tryParse(date),
    );
  }
}
